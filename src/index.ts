import { RequestScope, normalizeRequestTimeout } from './requestScope';
import { Linking, Platform } from 'react-native';
import { NativeModules } from 'react-native';

export type LinkMePayload = {
    cid?: string;
    linkId?: string;
    path?: string;
    params?: Record<string, string>;
    utm?: Record<string, string>;
    custom?: Record<string, string>;
    url?: string;
    isLinkMe?: boolean;
    duplicate?: boolean;
    claimId?: string;
    claimMethod?: string;
    matchConfidence?: string;
    attributionStatus?: string;
    contractVersion?: number;
    claimPolicyVersion?: number;

    navigationAllowed?: boolean;
    forceRedirectWeb?: boolean;
    webFallbackUrl?: string;
};

export type InstallOptions = {
    consent: 'granted' | 'denied' | 'unknown';
    lifecycle?: 'fresh' | 'unknown' | 'returning' | 'restore' | 'reset' | 'reinstall';
    basis?: 'host' | 'marker';
    ingestionKey?: string;
    environmentId?: string;
};

export type LinkMeConfig = {
    /** Deadline for the complete fetch/body operation. Defaults to 15000 ms. */
    requestTimeoutMs?: number;
    baseUrl?: string;
    appId?: string;
    appKey?: string;
    debug?: boolean;
    /** @deprecated Ignored. Pass user-selected text to claimPastedLink instead. */
    enablePasteboard?: boolean;
    /** @deprecated Ignored. A missed handoff never starts device matching. */
    allowInferredAttribution?: boolean;
    sendDeviceInfo?: boolean;
    includeVendorId?: boolean;
    includeAdvertisingId?: boolean;
};

type NormalizedConfig = LinkMeConfig & {
    baseUrl: string;
    apiBaseUrl: string;
    requestTimeoutMs: number;
};

type BufferedResponse = Pick<Response, 'ok' | 'status' | 'json' | 'text'>;

type Listener = (payload: LinkMePayload) => void;

type LinkingLike = typeof Linking;

type FetchLike = typeof fetch;

type ControllerDeps = {
    fetchImpl?: FetchLike;
    linking?: LinkingLike;
};

const UTM_KEYS = new Set([
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
    'utm_content',
    'utm_id',
    'utm_source_platform',
    'utm_creative_format',
    'utm_marketing_tactic',
    'tags',
]);

function splitSearchParams(searchParams: URLSearchParams): { params?: Record<string, string>; utm?: Record<string, string> } {
    const params: Record<string, string> = {};
    const utm: Record<string, string> = {};
    for (const [key, value] of searchParams.entries()) {
        if (UTM_KEYS.has(key)) {
            utm[key] = value;
        } else {
            params[key] = value;
        }
    }
    return {
        params: Object.keys(params).length ? params : undefined,
        utm: Object.keys(utm).length ? utm : undefined,
    };
}

class LinkMeController {
    private config: NormalizedConfig | undefined;
    private ready = false;
    private advertisingConsent = false;
    private debug = false;
    private userId: string | undefined;
    private lastPayload: LinkMePayload | null = null;
    private readonly listeners = new Set<Listener>();
    private readonly pendingUrls: string[] = [];
    private linkingSubscription: { remove: () => void } | null = null;
    private initialUrlChecked = false;
    private readonly fetchImpl: FetchLike;
    private readonly linking: LinkingLike | undefined;
    /** Requests from an earlier configuration must not publish into a newer one. */
    private generation = 0;
    private readonly requests = new RequestScope();

    constructor(deps?: ControllerDeps) {
        const impl = deps?.fetchImpl ?? (globalThis as any)?.fetch;
        if (typeof impl !== 'function') {
            throw new Error('fetch is not available; provide deps.fetchImpl');
        }
        this.fetchImpl = impl.bind(globalThis);
        this.linking = deps?.linking ?? Linking;
    }

    async configure(config: LinkMeConfig): Promise<void> {
        const normalized = normalizeConfig(config);
        this.cancelPendingRequests();
        const generation = this.generation;
        const hadConfig = this.config !== undefined;
        if (this.userId !== undefined || this.config?.appId !== normalized.appId || this.config?.baseUrl !== normalized.baseUrl) {
            this.clearAccountRecovery();
        }
        if (hadConfig) {
            this.pendingUrls.length = 0;
        }
        this.config = normalized;
        this.ready = false;
        this.lastPayload = null;
        this.initialUrlChecked = false;
        this.userId = undefined;
        this.advertisingConsent = !!config.includeAdvertisingId;
        const fallbackDev = Boolean((globalThis as any)?.__DEV__);
        this.debug = normalized.debug ?? fallbackDev;
        this.logDebug('configure', { baseUrl: normalized.baseUrl, debug: this.debug });
        this.subscribeToLinking();
        this.ready = true;
        await this.drainPending(generation);
    }

    async getInitialLink(): Promise<LinkMePayload | null> {
        const cfg = this.config;
        const generation = this.generation;
        if (!this.ready || !cfg) {
            return null;
        }
        if (this.lastPayload) {
            return this.lastPayload;
        }
        if (this.initialUrlChecked) {
            return null;
        }
        this.initialUrlChecked = true;
        try {
            const url = await this.linking?.getInitialURL?.();
            if (!this.isCurrent(generation, cfg)) return null;
            if (url) {
                return await this.processUrl(url, true, generation);
            }
        } catch {
            /* noop */
        }
        return this.isCurrent(generation, cfg) ? this.lastPayload : null;
    }

    async handleUrl(url: string): Promise<boolean> {
        if (!url) {
            return false;
        }
        if (!this.ready || !this.config) {
            this.pendingUrls.push(url);
            return false;
        }
        const payload = await this.processUrl(url, false, this.generation);
        return payload != null;
    }

    async claimDeferredIfAvailable(): Promise<LinkMePayload | null> {
        const cfg = this.config;
        const generation = this.generation;
        if (!cfg || !this.isCurrent(generation, cfg)) {
            this.logDebug('deferred.skip_no_config');
            return null;
        }
        if (Platform.OS !== 'android') return null;

        try {
            const mod: any = (NativeModules as any)?.LinkMeInstallReferrer;
            const getReferrer = mod?.getInstallReferrer;
            if (typeof getReferrer !== 'function') {
                this.logDebug('install_referrer.skip_module');
                return null;
            }
            this.logDebug('install_referrer.read');
            const referrer = String((await getReferrer()) || '').trim();
            if (!this.isCurrent(generation, cfg)) return null;
            if (!referrer) {
                this.logDebug('install_referrer.empty');
                return null;
            }

            this.logDebug('install_referrer.request');
            const res = await this.request(cfg, `${cfg.apiBaseUrl}/install-referrer`, {
                method: 'POST',
                headers: this.buildHeaders(true),
                body: JSON.stringify({ referrer }),
            });
            if (!this.isCurrent(generation, cfg)) return null;
            if (!res.ok) {
                this.logDebug('install_referrer.http_error', { status: res.status });
                return null;
            }
            const payload = await this.parsePayload(res);
            if (payload) {
                const handled = await this.maybeHandleForcedWebRedirect(payload, generation);
                if (handled || !this.isCurrent(generation, cfg)) return null;
                this.emit(payload, generation);
                if (!this.isCurrent(generation, cfg)) return null;
                void this.track('claim', { claim_type: 'install_referrer' });
                return payload;
            }
            return null;
        } catch (err) {
            this.logDebug('install_referrer.error', { message: err instanceof Error ? err.message : String(err) });
            return null;
        }
    }

    private readonly recovered = new Set<string>();
    private readonly pendingRecovery = new Set<string>();
    private readonly pendingAccounts = new Set<string>();
    private lastWasAccount = false;

    private clearAccountRecovery(): void {
        if (this.lastWasAccount) this.lastPayload = null;
        this.lastWasAccount = false;
        for (const key of this.pendingAccounts) {
            this.redemptionIds.delete(key);
            this.recovered.add(key);
        }
        this.pendingAccounts.clear();
    }

    private readonly redemptionIds = new Map<string,string>();

    async configureInstall(options: InstallOptions): Promise<boolean> {
        const cfg = this.config;
        if (!cfg?.appId) return false;
        const bridge = Platform.OS === 'ios' ? NativeModules.LinkMeInstallBridge : NativeModules.LinkMeInstallReferrer;
        return !!(await bridge?.configureInstall?.({ ...options, appId: cfg.appId, baseUrl: cfg.baseUrl, appKey: cfg.appKey }));
    }

    async recoverAccount(reference: string, crossDevice = false): Promise<LinkMePayload | null> {
        const cfg = this.config;
        if (!cfg || !/^[a-f0-9]{48}$/.test(reference)) return null;
        const generation = this.generation;
        const value = await this.recover(cfg, 'account', reference, crossDevice);
        if (!value || !this.isCurrent(generation, cfg)) return null;
        this.emit(value, generation, true);
        return this.isCurrent(generation, cfg) ? value : null;
    }

    private async recover(cfg: NormalizedConfig, method: string, reference: string, crossDevice = false): Promise<LinkMePayload | null> {
        const bridge = NativeModules.LinkMeInstallBridge;
        const generation = this.generation;
        if (!bridge?.redemption || !cfg.appId || Platform.OS !== 'ios' || !cfg.baseUrl.startsWith('https://')) return null;
        const key = [cfg.appId, reference].join('/');
        if (this.recovered.has(key) || this.pendingRecovery.has(key)) return null;
        this.pendingRecovery.add(key);
        if (method === 'account') this.pendingAccounts.add(key);
        try {
            const { appIdentifier, redemptionId } = await bridge.redemption();
            if (!this.isCurrent(generation, cfg)) return null;
            if (!this.redemptionIds.has(key)) this.redemptionIds.set(key, redemptionId);
            const res = await this.request(cfg, cfg.apiBaseUrl + '/install-handoff/v1', {
                method: 'POST', headers: this.buildHeaders(true),
                body: JSON.stringify({
                    method, reference, appIdentifier, redemptionId: this.redemptionIds.get(key),
                    ...(method === 'account' && crossDevice === true ? { crossDevice: true } : {}),
                }),
            });
            if (!res.ok || !this.isCurrent(generation, cfg)) return null;
            const answer = await res.json();
            if (typeof answer?.receipt !== 'string') return null;
            const payload = await this.parsePayload({ ok: true, status: 200, json: async () => answer.payload, text: async () => '' });
            if (!payload || payload.navigationAllowed === false || !this.isCurrent(generation, cfg)) return null;
            this.pendingAccounts.delete(key);
            this.recovered.add(key);
            this.redemptionIds.delete(key);
            void Promise.resolve().then(() => {
                if (this.isCurrent(generation, cfg)) return bridge.attachInstall({ receipt: answer.receipt, appId: cfg.appId });
            }).catch(() => {});
            return payload;
        } catch {
            return null;
        } finally {
            this.pendingRecovery.delete(key);
        }
    }

    /** Accept text from a system paste control or user-submitted input only. */
    async claimPastedLink(text: string): Promise<LinkMePayload | null> {
        const cfg = this.config;
        const generation = this.generation;
        if (!cfg?.appId?.trim() || !this.isCurrent(generation, cfg)) return null;
        const cid = this.pastedCid(text, cfg);
        if (!cid) return null;
        const payload = cid.length === 40 ? await this.recover(cfg,'code',cid) : await this.resolveCidWithConfig(cfg, cid);
        if (!payload || !this.isCurrent(generation, cfg)) return null;
        const handled = await this.maybeHandleForcedWebRedirect(payload, generation);
        if (handled || !this.isCurrent(generation, cfg)) return null;
        this.emit(payload, generation);
        return this.isCurrent(generation, cfg) ? payload : null;
    }

    private pastedCid(text: string, cfg: NormalizedConfig): string | null {
        if (typeof text !== 'string' || text.length > 2048) return null;
        const value = text.trim();
        const token = /^linkme:cid=([a-fA-F0-9]{8,64})$/.exec(value);
        if (token) return token[1];
        // Legacy landing pages copied a URL. Only the CID goes to the configured API.
        if (/\s/.test(value) || !/^https:\/\//i.test(value)) return null;
        try {
            const url = new URL(value);
            if (url.username || url.password || url.port) return null;
            if (url.hostname !== 'li-nk.me' && !url.hostname.endsWith('.li-nk.me') &&
                url.hostname !== new URL(cfg.baseUrl).hostname) return null;
            const ids = url.searchParams.getAll('cid');
            return ids.length === 1 && /^[a-fA-F0-9]{8,64}$/.test(ids[0]) ? ids[0] : null;
        } catch {
            return null;
        }
    }

    private async resolveCidWithConfig(cfg: NormalizedConfig, cid: string): Promise<LinkMePayload | null> {
        try {
            const res = await this.request(cfg, `${cfg.apiBaseUrl}/deeplink?cid=${encodeURIComponent(cid)}`, {
                method: 'GET',
                headers: this.buildHeaders(false),
            });
            if (!res.ok) {
                return null;
            }
            const payload = await this.parsePayload(res);
            if (payload && payload.cid === undefined) payload.cid = cid;
            return payload;
        } catch {
            return null;
        }
    }

    setUserId(userId: string | null): void {
        if (this.userId !== (userId ?? undefined) || (userId === null && (this.lastWasAccount || this.pendingAccounts.size))) {
            this.cancelPendingRequests();
            this.clearAccountRecovery();
        }
        this.userId = userId ?? undefined;
    }

    setAdvertisingConsent(granted: boolean): void {
        this.advertisingConsent = granted;
    }

    async setReady(): Promise<void> {
        const generation = this.generation;
        this.ready = true;
        await this.drainPending(generation);
    }

    async track(event: string, properties?: Record<string, any>): Promise<void> {
        const cfg = this.config;
        if (!cfg || !event) {
            return;
        }
        try {
            const detail =
                properties === undefined
                    ? undefined
                    : typeof properties === 'string'
                        ? properties
                        : JSON.stringify(properties);
            const body: Record<string, any> = {
                type: event,
                cid: this.lastPayload?.cid,
                linkId: this.lastPayload?.linkId,
                detail,
                platform: Platform.OS,
                timestamp: Math.floor(Date.now() / 1000),
            };
            if (this.userId) {
                body.userId = this.userId;
            }
            const res = await this.request(cfg, `${cfg.apiBaseUrl}/app-events`, {
                method: 'POST',
                headers: this.buildHeaders(true),
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const text = await res.text().catch(() => undefined);
                this.logDebug('app_events.http_error', { status: res.status, body: text });
                console.warn('[LinkMe SDK] app_events.http_error', { status: res.status, body: text });
            }
        } catch {
            this.logDebug('app_events.network_error');
            console.warn('[LinkMe SDK] app_events.network_error');
        }
    }

    onLink(listener: Listener): { remove: () => void } {
        this.listeners.add(listener);
        return {
            remove: () => {
                this.listeners.delete(listener);
            },
        };
    }

    cancelPendingRequests(): void {
        this.generation += 1;
        this.requests.cancelAll();
    }

    dispose(): void {
        this.cancelPendingRequests();
        this.clearAccountRecovery();
        this.linkingSubscription?.remove();
        this.linkingSubscription = null;
        this.listeners.clear();
        this.pendingUrls.length = 0;
        this.lastPayload = null;
        this.initialUrlChecked = false;
        this.ready = false;
        this.config = undefined;
        this.userId = undefined;
    }

    private subscribeToLinking(): void {
        if (this.linkingSubscription || !this.linking || typeof this.linking.addEventListener !== 'function') {
            return;
        }
        const handler = (event: { url: string } | string) => {
            const incoming = typeof event === 'string' ? event : event?.url;
            if (incoming) {
                this.handleIncomingUrl(incoming);
            }
        };
        const maybeSubscription = (this.linking as any).addEventListener('url', handler);
        if (maybeSubscription && typeof maybeSubscription.remove === 'function') {
            this.linkingSubscription = maybeSubscription;
        } else if (typeof (this.linking as any).removeEventListener === 'function') {
            this.linkingSubscription = { remove: () => (this.linking as any).removeEventListener('url', handler) };
        } else {
            this.linkingSubscription = { remove: () => { } };
        }
    }

    private handleIncomingUrl(url: string): void {
        if (!url) {
            return;
        }
        if (!this.ready || !this.config) {
            this.pendingUrls.push(url);
            return;
        }
        void this.processUrl(url);
    }

    private async drainPending(generation: number): Promise<void> {
        if (!this.ready || !this.config || !this.isCurrent(generation, this.config)) {
            return;
        }
        while (this.pendingUrls.length > 0) {
            const url = this.pendingUrls.shift();
            if (url) {
                await this.processUrl(url, false, generation);
            }
            if (!this.config || !this.isCurrent(generation, this.config)) return;
        }
    }

    private async processUrl(url: string, suppressForcedReturn = false, generation = this.generation): Promise<LinkMePayload | null> {
        const cfg = this.config;
        if (!cfg || !this.isCurrent(generation, cfg)) {
            return null;
        }
        const parsed = this.parseUrl(url);
        if (!parsed) {
            return null;
        }
        const cid = parsed.searchParams?.get('cid');
        let payload: LinkMePayload | null = null;
        const continuation = /\/continue\/([a-f0-9]{48})$/.exec(parsed.pathname);
        if (continuation && parsed.protocol === 'https:' && !parsed.search && !parsed.hash) {
            payload = await this.recover(cfg,'browser',continuation[1]);
        } else if (cid) {
            payload = await this.resolveCid(cfg, cid);
        } else if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            payload = await this.resolveUniversalLink(cfg, url);
        }
        if (!this.isCurrent(generation, cfg)) return null;
        if (payload) {
            const handled = await this.maybeHandleForcedWebRedirect(payload, generation);
            if (!this.isCurrent(generation, cfg)) return null;
            if (handled) return suppressForcedReturn ? null : payload;
            this.emit(payload, generation);
        }
        return this.isCurrent(generation, cfg) ? payload : null;
    }

    private parseUrl(url: string): URL | null {
        try {
            return new URL(url);
        } catch {
            try {
                return new URL(url, 'https://placeholder.local');
            } catch {
                return null;
            }
        }
    }

    private async resolveCid(cfg: NormalizedConfig, cid: string): Promise<LinkMePayload | null> {
        try {
            const headers = this.buildHeaders(false);
            const device = cfg.sendDeviceInfo === false ? undefined : this.buildDevicePayload();
            if (device) {
                headers['x-linkme-device'] = JSON.stringify(device);
            }
            const res = await this.request(cfg, `${cfg.apiBaseUrl}/deeplink?cid=${encodeURIComponent(cid)}`, {
                method: 'GET',
                headers,
            });
            if (!res.ok) {
                return null;
            }
            const payload = await this.parsePayload(res);
            if (payload && payload.cid === undefined) payload.cid = cid;
            return payload;
        } catch {
            return null;
        }
    }

    private async resolveUniversalLink(cfg: NormalizedConfig, url: string): Promise<LinkMePayload | null> {
        try {
            const body: Record<string, any> = { url };
            const device = cfg.sendDeviceInfo === false ? undefined : this.buildDevicePayload();
            if (device) {
                body.device = device;
            }
            const res = await this.request(cfg, `${cfg.apiBaseUrl}/deeplink/resolve-url`, {
                method: 'POST',
                headers: this.buildHeaders(true),
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const errorCode = await this.readErrorCode(res);
                if (errorCode === 'domain_not_found') {
                    const parsed = this.parseUrl(url);
                    if (parsed) {
                        return this.buildBasicUniversalPayload(parsed);
                    }
                }
                return null;
            }
            return await this.parsePayload(res);
        } catch {
            return null;
        }
    }

    private buildHeaders(includeContentType: boolean): Record<string, string> {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (includeContentType) {
            headers['Content-Type'] = 'application/json';
        }
        if (this.config?.appId) {
            headers['x-app-id'] = this.config.appId;
        }
        if (this.config?.appKey) {
            headers['x-api-key'] = this.config.appKey;
        }
        return headers;
    }

    private buildDevicePayload(): Record<string, any> | undefined {
        const cfg = this.config;
        if (!cfg) {
            return undefined;
        }
        const device: Record<string, any> = {
            platform: Platform.OS,
        };
        const version = Platform.Version as string | number | undefined;
        if (version !== undefined) {
            device.osVersion = typeof version === 'string' ? version : String(version);
        }
        const locale = getLocale();
        if (locale) {
            device.locale = locale;
        }
        const timezone = getTimezone();
        if (timezone) {
            device.timezone = timezone;
        }
        const consent: Record<string, any> = {};
        if (cfg.includeVendorId) {
            consent.vendor = true;
        }
        if (this.advertisingConsent) {
            consent.advertising = true;
        }
        device.consent = consent;
        return device;
    }

    private request(cfg: NormalizedConfig, input: RequestInfo | URL, init?: RequestInit): Promise<BufferedResponse> {
        return this.requests.run(cfg.requestTimeoutMs, async (signal) => {
            if (this.config !== cfg) throw new Error('LinkMe configuration changed');
            const res = await this.fetchImpl(input, { ...init, signal });
            const text = await res.text();
            return { ok: res.ok, status: res.status, json: async () => JSON.parse(text), text: async () => text };
        }, [init?.signal]);
    }

    private async parsePayload(res: BufferedResponse, assumeLinkMe = true): Promise<LinkMePayload | null> {
        try {
            const json = (await res.json()) as unknown;
            if (!json || typeof json !== 'object' || Array.isArray(json)) {
                return null;
            }
            const raw = json as Record<string, unknown>;
            if (raw.navigationAllowed != null && typeof raw.navigationAllowed !== 'boolean') return null;
            const payload: LinkMePayload = {};
            let hasPayloadField = false;
            if (typeof raw.cid === 'string') { payload.cid = raw.cid; hasPayloadField = true; }
            if (typeof raw.linkId === 'string') { payload.linkId = raw.linkId; hasPayloadField = true; }
            if (typeof raw.path === 'string') { payload.path = raw.path; hasPayloadField = true; }
            if (typeof raw.url === 'string') { payload.url = raw.url; hasPayloadField = true; }
            if (typeof raw.isLinkMe === 'boolean') { payload.isLinkMe = raw.isLinkMe; hasPayloadField = true; }
            if (typeof raw.duplicate === 'boolean') { payload.duplicate = raw.duplicate; hasPayloadField = true; }
            for (const key of ["claimId", "claimMethod", "matchConfidence", "attributionStatus"] as const) {
                if (typeof raw[key] === 'string') payload[key] = raw[key];
            }
            for (const key of ["contractVersion", "claimPolicyVersion"] as const) {
                const value = raw[key];
                if (typeof value === 'number' && Number.isInteger(value) && value > 0) payload[key] = value;
            }
            if (typeof raw.navigationAllowed === 'boolean') {
                payload.navigationAllowed = raw.navigationAllowed;
                if (raw.navigationAllowed === false && typeof raw.claimId === 'string' && raw.claimId.trim()) hasPayloadField = true;
            }
            if (typeof raw.forceRedirectWeb === 'boolean') { payload.forceRedirectWeb = raw.forceRedirectWeb; hasPayloadField = true; }
            if (typeof raw.webFallbackUrl === 'string') { payload.webFallbackUrl = raw.webFallbackUrl; hasPayloadField = true; }
            for (const key of ['params', 'utm', 'custom'] as const) {
                const value = raw[key];
                if (value && typeof value === 'object' && !Array.isArray(value)) {
                    const entries = Object.entries(value as Record<string, unknown>)
                        .filter(([, item]) => typeof item === 'string') as Array<[string, string]>;
                    if (entries.length) {
                        payload[key] = Object.fromEntries(entries);
                        hasPayloadField = true;
                    }
                }
            }
            if (!hasPayloadField) return null;
            if (assumeLinkMe && raw.isLinkMe === undefined) {
                payload.isLinkMe = true;
            }
            return payload;
        } catch (err) {
            this.logDebug('payload.parse_error', { message: err instanceof Error ? err.message : String(err) });
            return null;
        }
    }

    private async readErrorCode(res: BufferedResponse): Promise<string | undefined> {
        try {
            const data = (await res.json()) as { error?: unknown } | null;
            return typeof data?.error === 'string' ? data.error : undefined;
        } catch {
            return undefined;
        }
    }

    private buildBasicUniversalPayload(parsed: URL): LinkMePayload {
        const { params, utm } = splitSearchParams(parsed.searchParams);
        return {
            path: parsed.pathname || '/',
            params,
            utm,
            url: parsed.toString(),
            isLinkMe: false,
        };
    }

    private emit(payload: LinkMePayload, generation: number, account = false): void {
        if (generation !== this.generation || !this.ready) return;
        if (payload.navigationAllowed === false) return;
        this.lastWasAccount = account;
        this.lastPayload = payload;
        for (const listener of this.listeners) {
            if (generation !== this.generation) break;
            try {
                listener(payload);
            } catch {
                /* noop */
            }
        }
    }

    private logDebug(event: string, details?: Record<string, any>): void {
        if (!this.debug) {
            return;
        }
        try {
            if (details) {
                console.log(`[LinkMe SDK] ${event}`, details);
            } else {
                console.log(`[LinkMe SDK] ${event}`);
            }
        } catch {
            /* noop */
        }
    }

    private async maybeHandleForcedWebRedirect(payload: LinkMePayload, generation: number): Promise<boolean> {
        if (generation !== this.generation || !this.ready) return true;
        if (payload.navigationAllowed === false) return true;
        if (payload.forceRedirectWeb !== true) {
            return false;
        }
        const target = String(payload.webFallbackUrl || '').trim();
        if (!target) {
            this.logDebug('force_web.enabled_but_missing_url', { linkId: payload.linkId });
            return false;
        }
        try {
            await this.linking?.openURL?.(target);
            this.logDebug('force_web.browser_open', { linkId: payload.linkId, url: target });
            return true;
        } catch (err) {
            this.logDebug('force_web.browser_open_failed', { message: err instanceof Error ? err.message : String(err), url: target });
            return false;
        }
    }

    private isCurrent(generation: number, cfg: NormalizedConfig): boolean {
        return this.generation === generation && this.config === cfg && this.ready;
    }
}

function normalizeConfig(config: LinkMeConfig): NormalizedConfig {
    const baseUrl = config?.baseUrl || 'https://li-nk.me';
    const trimmed = baseUrl.replace(/\/$/, '');
    return {
        ...config,
        baseUrl: trimmed,
        apiBaseUrl: `${trimmed}/api`,
        requestTimeoutMs: normalizeRequestTimeout(config.requestTimeoutMs),
    };
}

function getLocale(): string | undefined {
    try {
        const intl = (Intl as any)?.DateTimeFormat;
        if (typeof intl === 'function') {
            const resolved = new intl().resolvedOptions();
            const locale = resolved?.locale ?? resolved?.localeMatcher;
            return typeof locale === 'string' ? locale : undefined;
        }
    } catch {
        /* noop */
    }
    return undefined;
}

function getTimezone(): string | undefined {
    try {
        const intl = (Intl as any)?.DateTimeFormat;
        if (typeof intl === 'function') {
            const resolved = new intl().resolvedOptions();
            const tz = resolved?.timeZone ?? resolved?.timeZoneName;
            return typeof tz === 'string' ? tz : undefined;
        }
    } catch {
        /* noop */
    }
    return undefined;
}

const defaultController = new LinkMeController();

export async function configure(config: LinkMeConfig): Promise<void> {
    await defaultController.configure(config);
}

export function getInitialLink(): Promise<LinkMePayload | null> {
    return defaultController.getInitialLink();
}

export function handleUrl(url: string): Promise<boolean> {
    return defaultController.handleUrl(url);
}

export function configureInstall(options: InstallOptions): Promise<boolean> {
    return defaultController.configureInstall(options);
}

export function recoverAccount(reference: string, crossDevice = false): Promise<LinkMePayload | null> {
    return defaultController.recoverAccount(reference, crossDevice);
}

export function claimPastedLink(text: string): Promise<LinkMePayload | null> {
    return defaultController.claimPastedLink(text);
}

export function claimDeferredIfAvailable(): Promise<LinkMePayload | null> {
    return defaultController.claimDeferredIfAvailable();
}

export function setUserId(userId: string | null): Promise<void> {
    defaultController.setUserId(userId);
    return Promise.resolve();
}

export function setAdvertisingConsent(granted: boolean): Promise<void> {
    defaultController.setAdvertisingConsent(granted);
    return Promise.resolve();
}

export function setReady(): Promise<void> {
    return defaultController.setReady();
}

export function track(event: string, properties?: Record<string, any>): Promise<void> {
    return defaultController.track(event, properties);
}

export function onLink(listener: Listener): { remove: () => void } {
    return defaultController.onLink(listener);
}

export function cancelPendingRequests(): void {
    defaultController.cancelPendingRequests();
}

export function dispose(): void {
    defaultController.dispose();
}

export class LinkMeClient {
    private readonly controller: LinkMeController;

    constructor(deps?: ControllerDeps) {
        this.controller = new LinkMeController(deps);
    }

    configure(config: LinkMeConfig): Promise<void> {
        return this.controller.configure(config);
    }

    getInitialLink(): Promise<LinkMePayload | null> {
        return this.controller.getInitialLink();
    }

    handleUrl(url: string): Promise<boolean> {
        return this.controller.handleUrl(url);
    }

    configureInstall(options: InstallOptions): Promise<boolean> {
        return this.controller.configureInstall(options);
    }

    recoverAccount(reference: string, crossDevice = false): Promise<LinkMePayload | null> {
        return this.controller.recoverAccount(reference, crossDevice);
    }

    claimPastedLink(text: string): Promise<LinkMePayload | null> {
        return this.controller.claimPastedLink(text);
    }

    claimDeferredIfAvailable(): Promise<LinkMePayload | null> {
        return this.controller.claimDeferredIfAvailable();
    }

    setUserId(userId: string | null): Promise<void> {
        this.controller.setUserId(userId);
        return Promise.resolve();
    }

    setAdvertisingConsent(granted: boolean): Promise<void> {
        this.controller.setAdvertisingConsent(granted);
        return Promise.resolve();
    }

    setReady(): Promise<void> {
        return this.controller.setReady();
    }

    track(event: string, properties?: Record<string, any>): Promise<void> {
        return this.controller.track(event, properties);
    }

    onLink(listener: Listener): { remove: () => void } {
        return this.controller.onLink(listener);
    }

    cancelPendingRequests(): void {
        this.controller.cancelPendingRequests();
    }

    dispose(): void {
        this.controller.dispose();
    }
}

export default LinkMeClient;
