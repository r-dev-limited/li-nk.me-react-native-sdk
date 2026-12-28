#import <React/RCTBridgeModule.h>

@interface LinkMeInstallBridge : NSObject <RCTBridgeModule>
@end

@implementation LinkMeInstallBridge
RCT_EXPORT_MODULE(LinkMeInstallBridge)
+ (BOOL)requiresMainQueueSetup { return NO; }

// The core is optional for existing link-only apps.
- (BOOL)invokeCore:(NSString *)name values:(NSDictionary *)values {
  Class owner = NSClassFromString(@"LinkMeInstall");
  SEL selector = NSSelectorFromString(name);
  if (!owner || ![owner respondsToSelector:selector]) return NO;
  NSNumber *(*invoke)(id, SEL, NSDictionary *) = (void *)[owner methodForSelector:selector];
  return [invoke(owner, selector, values) boolValue];
}
RCT_EXPORT_METHOD(configureInstall:(NSDictionary *)values resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  resolve(@([self invokeCore:@"configureInstall:" values:values]));
}
RCT_EXPORT_METHOD(attachInstall:(NSDictionary *)values resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  resolve(@([self invokeCore:@"attachInstall:" values:values]));
}
RCT_EXPORT_METHOD(redemption:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  resolve(@{@"appIdentifier": NSBundle.mainBundle.bundleIdentifier ?: @"", @"redemptionId": NSUUID.UUID.UUIDString});
}
@end
