import { useEffect, useRef, useState } from 'react';
import { Stack } from 'expo-router';
import { Platform, Text, View } from 'react-native';
import {
    configure,
    getInitialLink,
    onLink,
    claimDeferredIfAvailable,
    LinkMePayload,
} from '@li-nk.me/react-native-sdk';
import { usePathname, useRouter } from 'expo-router';

export default function RootLayout() {
    const router = useRouter();
    const pathname = usePathname();
    const currentPath = useRef(pathname);
    currentPath.current = pathname;
    const [isReady, setIsReady] = useState(false);
    const [setupError, setSetupError] = useState('');

    useEffect(() => {
        let active = true;
        let subscription: { remove: () => void } | undefined;
        const appId = process.env.EXPO_PUBLIC_LINKME_APP_ID;
        if (!appId) {
            // Keep the navigation demo usable without contacting a live app.
            setIsReady(true);
            return;
        }

        (async () => {
            try {
                await configure({
                    baseUrl: process.env.EXPO_PUBLIC_LINKME_BASE_URL || 'https://li-nk.me',
                    appId,
                    appKey: process.env.EXPO_PUBLIC_LINKME_APP_KEY,
                    sendDeviceInfo: false,
                    includeVendorId: false,
                    includeAdvertisingId: false,
                    debug: false,
                });
                if (!active) return;
                // The SDK delivers initial and deferred results to the same listener.
                subscription = onLink((payload: LinkMePayload) => {
                    if (!active || !payload.path || payload.navigationAllowed === false) return;
                    const path = payload.path.startsWith('/') ? payload.path : '/' + payload.path;
                    if ((path === '/' || path === '/profile' || path === '/settings') && path !== currentPath.current) {
                        router.replace(path);
                    }
                });
                const initial = await getInitialLink();
                if (active && !initial && Platform.OS === 'android') {
                    await claimDeferredIfAvailable();
                }
                if (active) setIsReady(true);
            } catch {
                if (active) setSetupError('Could not configure LinkMe. Check the example settings.');
            }
        })();

        return () => {
            active = false;
            subscription?.remove();
        };
    }, [router]);

    if (setupError) return <Text>{setupError}</Text>;
    if (!isReady) {
        return null;
    }

    return (
        <View style={{ flex: 1 }}>
            <Stack
                screenOptions={{
                    headerShown: true,
                }}
            >
                <Stack.Screen name="index" options={{ title: 'Home' }} />
                <Stack.Screen name="profile" options={{ title: 'Profile' }} />
                <Stack.Screen name="settings" options={{ title: 'Settings' }} />
            </Stack>
        </View>
    );
}
