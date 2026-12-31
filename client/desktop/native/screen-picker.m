#import <Cocoa/Cocoa.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <unistd.h>

// Own the system picker in a short-lived process so leaving a meeting can
// dismiss it without terminating Electron or another meeting's media.
API_AVAILABLE(macos(15.2))
@interface MeetingScreenPicker : NSObject <SCContentSharingPickerObserver>
@end

@implementation MeetingScreenPicker
- (void)finish:(NSDictionary *)selection {
  NSData *data = [NSJSONSerialization dataWithJSONObject:selection options:0 error:nil];
  fwrite(data.bytes, 1, data.length, stdout);
  fflush(stdout);
  [SCContentSharingPicker sharedPicker].active = NO;
  exit(0);
}
- (void)contentSharingPicker:(SCContentSharingPicker *)picker
       didUpdateWithFilter:(SCContentFilter *)filter forStream:(SCStream *)stream {
  if (filter.style == SCShareableContentStyleWindow && filter.includedWindows.count == 1) {
    [self finish:@{@"kind": @"window", @"id": @(filter.includedWindows.firstObject.windowID)}];
  } else if (filter.style == SCShareableContentStyleDisplay && filter.includedDisplays.count == 1) {
    [self finish:@{@"kind": @"screen", @"id": @(filter.includedDisplays.firstObject.displayID)}];
  } else {
    [self finish:@{@"cancelled": @YES}];
  }
}
- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {
  [self finish:@{@"cancelled": @YES}];
}
- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {
  [self finish:@{@"error": error.localizedDescription ?: @"无法打开窗口选择器"}];
}
@end

int main(void) {
  @autoreleasepool {
    if (@available(macOS 15.2, *)) {
      NSApplication *app = [NSApplication sharedApplication];
      [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
      static MeetingScreenPicker *observer;
      observer = [MeetingScreenPicker new];
      SCContentSharingPicker *picker = [SCContentSharingPicker sharedPicker];
      SCContentSharingPickerConfiguration *config = [SCContentSharingPickerConfiguration new];
      config.allowedPickerModes = SCContentSharingPickerModeSingleWindow | SCContentSharingPickerModeSingleDisplay;
      config.allowsChangingSelectedContent = NO;
      picker.defaultConfiguration = config;
      picker.maximumStreamCount = @1;
      [picker addObserver:observer];
      picker.active = YES;
      // The helper must never outlive its Electron owner, including a crash.
      static dispatch_source_t parentMonitor;
      parentMonitor = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, getppid(), DISPATCH_PROC_EXIT, dispatch_get_main_queue());
      dispatch_source_set_event_handler(parentMonitor, ^{ exit(0); });
      dispatch_resume(parentMonitor);
      dispatch_async(dispatch_get_main_queue(), ^{
        [picker presentPickerUsingContentStyle:SCShareableContentStyleWindow];
      });
      [app run];
    }
  }
  return 0;
}
