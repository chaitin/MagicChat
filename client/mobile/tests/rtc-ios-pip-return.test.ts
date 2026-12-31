import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("iOS native PiP distinguishes ordinary app return from explicit full-screen expansion", { skip: process.platform !== "darwin" }, () => {
  const source = readFileSync(new URL("../node_modules/@livekit/react-native-webrtc/ios/RCTWebRTC/LKRNPIPController.m", import.meta.url), "utf8");
  const methods = [
    /- \(void\)applicationWillEnterForeground:[\s\S]*?\n\}/,
    /- \(void\)stopPIP[\s\S]*?\n\}/,
    /- \(void\)startPIP[\s\S]*?\n\}/,
    /- \(void\)observeValueForKeyPath:[\s\S]*?\n\}/,
    /- \(void\)pictureInPictureControllerWillStartPictureInPicture:[\s\S]*?\n\}/,
    /- \(void\)pictureInPictureControllerDidStopPictureInPicture:[\s\S]*?\n\}/,
    /- \(void\)pictureInPictureController:\(AVPictureInPictureController \*\)pictureInPictureController\n    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:[\s\S]*?\n\}/,
  ].map(expression => {
    const method = source.match(expression)?.[0];
    assert.ok(method, "execute the installed native PiP implementation");
    return method;
  });
  const directory = mkdtempSync(join(tmpdir(), "magicchat-pip-return-"));
  try {
    const file = join(directory, "return.m"), binary = join(directory, "return-test");
    writeFileSync(file, `
#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>
enum { UISceneActivationStateForegroundActive = 0 };
static dispatch_block_t scheduled;
static void schedule(dispatch_time_t time, dispatch_queue_t queue, dispatch_block_t callback) { scheduled = [callback copy]; }
#define dispatch_after schedule
#define NSLog(...) ((void)0)
@interface Scene : NSObject
@property int activationState;
@end
@implementation Scene @end
@interface Window : NSObject
@property Scene *windowScene;
@end
@implementation Window @end
@interface View : NSObject
@property Window *window;
@end
@implementation View @end
@interface AVPictureInPictureController : NSObject
@property BOOL isPictureInPictureActive;
@property BOOL isPictureInPicturePossible;
@property int stops, starts;
- (void)stopPictureInPicture;
- (void)startPictureInPicture;
@end
@implementation AVPictureInPictureController
- (void)stopPictureInPicture { self.stops++; self.isPictureInPictureActive = NO; }
- (void)startPictureInPicture { self.starts++; }
@end
@interface SampleView : NSObject
@property BOOL shouldRender;
@end
@implementation SampleView @end
@interface LKRNPIPController : NSObject
@property BOOL stopAutomatically, starting, stopWhenStarted, returningToInline, restoringFullScreen, startRequested;
@property NSString *meetingScope;
@property View *sourceView;
@property AVPictureInPictureController *pipController;
@property SampleView *sampleView;
- (void)startPIP;
- (void)stopPIP;
- (void)applicationWillEnterForeground:(NSNotification *)notification;
- (void)pictureInPictureControllerWillStartPictureInPicture:(AVPictureInPictureController *)controller;
- (void)pictureInPictureControllerDidStopPictureInPicture:(AVPictureInPictureController *)controller;
- (void)pictureInPictureController:(AVPictureInPictureController *)controller restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:(void (^)(BOOL))completion;
@end
@implementation LKRNPIPController
${methods.join("\n")}
@end
#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "failed at %d\\n", __LINE__); exit(1); } } while (0)
int main(void) {
    @autoreleasepool {
        NSMutableArray *events = [NSMutableArray array];
        id observer = [NSNotificationCenter.defaultCenter addObserverForName:@"MagicChatPictureInPictureChanged" object:nil queue:nil
            usingBlock:^(NSNotification *notification) { [events addObject:notification.userInfo]; }];
        LKRNPIPController *pip = [LKRNPIPController new];
        pip.meetingScope = @"meeting"; pip.stopAutomatically = YES;
        pip.pipController = [AVPictureInPictureController new];
        pip.sourceView = [View new]; pip.sourceView.window = [Window new];
        pip.sourceView.window.windowScene = [Scene new];
        pip.sampleView = [SampleView new];
        [pip startPIP];
        CHECK(pip.startRequested && pip.pipController.starts == 0);
        pip.pipController.isPictureInPicturePossible = YES;
        [pip observeValueForKeyPath:@"pictureInPicturePossible" ofObject:pip.pipController
            change:@{NSKeyValueChangeNewKey: @YES} context:nil];
        CHECK(!pip.startRequested && pip.pipController.starts == 1);
        pip.starting = NO;
        pip.pipController.isPictureInPicturePossible = NO;
        [pip startPIP]; [pip stopPIP];
        CHECK(!pip.startRequested);
        pip.pipController.isPictureInPicturePossible = YES;
        [pip observeValueForKeyPath:@"pictureInPicturePossible" ofObject:pip.pipController
            change:@{NSKeyValueChangeNewKey: @YES} context:nil];
        CHECK(pip.pipController.starts == 1);
        [pip pictureInPictureControllerWillStartPictureInPicture:pip.pipController];
        CHECK([events.lastObject[@"starting"] boolValue] && ![events.lastObject[@"active"] boolValue]);
        CHECK(pip.sampleView.shouldRender);
        pip.starting = NO; pip.pipController.isPictureInPictureActive = YES;
        [pip applicationWillEnterForeground:nil]; scheduled();
        CHECK(pip.pipController.stops == 1 && pip.returningToInline);
        __block BOOL completed = NO;
        [pip pictureInPictureController:pip.pipController restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:^(BOOL restored) { completed = restored; }];
        CHECK(completed && ![events.lastObject[@"restore"] boolValue]);
        CHECK([events.lastObject[@"presentation"] isEqual:@"compact"]);
        [pip pictureInPictureControllerDidStopPictureInPicture:pip.pipController];
        CHECK([events.lastObject[@"presentation"] isEqual:@"compact"]);
        CHECK(!pip.returningToInline);
        // A new background PiP session clears the previous return intent.
        [pip pictureInPictureControllerWillStartPictureInPicture:pip.pipController];
        pip.starting = NO; pip.pipController.isPictureInPictureActive = YES;
        pip.sourceView.window.windowScene.activationState = 2;
        [pip pictureInPictureController:pip.pipController restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:^(BOOL restored) {}];
        CHECK([events.lastObject[@"restore"] boolValue] && !events.lastObject[@"presentation"]);
        pip.sourceView.window.windowScene.activationState = 0;
        [pip applicationWillEnterForeground:nil]; scheduled();
        CHECK(pip.pipController.stops == 1 && !pip.returningToInline);
        [pip pictureInPictureControllerDidStopPictureInPicture:pip.pipController];
        CHECK(!events.lastObject[@"presentation"]);
        // A system expand callback remains explicit when the scene is already
        // active. Scene activation alone must not turn it into an inline return.
        [pip pictureInPictureControllerWillStartPictureInPicture:pip.pipController];
        pip.starting = NO;
        [pip pictureInPictureController:pip.pipController restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:^(BOOL restored) {}];
        CHECK([events.lastObject[@"restore"] boolValue]);
        CHECK(!events.lastObject[@"presentation"]);
        [pip pictureInPictureControllerDidStopPictureInPicture:pip.pipController];
        // A foreground notification must not stop PiP if the scene goes back
        // to the background before its delayed transition runs.
        [pip pictureInPictureControllerWillStartPictureInPicture:pip.pipController];
        pip.starting = NO; pip.pipController.isPictureInPictureActive = YES;
        [pip applicationWillEnterForeground:nil];
        pip.sourceView.window.windowScene.activationState = 2;
        scheduled();
        CHECK(pip.pipController.stops == 1 && pip.pipController.isPictureInPictureActive);
        // Meeting windows explicitly disable automatic stopping: returning to
        // chat then going home again must retain the already-started AVKit PiP.
        pip.stopAutomatically = NO;
        pip.sourceView.window.windowScene.activationState = 0;
        scheduled = nil;
        [pip applicationWillEnterForeground:nil];
        CHECK(!scheduled && pip.pipController.stops == 1 && pip.pipController.isPictureInPictureActive);
        [pip pictureInPictureController:pip.pipController restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:^(BOOL restored) {}];
        CHECK([events.lastObject[@"restore"] boolValue] && !events.lastObject[@"presentation"]);
        [NSNotificationCenter.defaultCenter removeObserver:observer];
        puts("RTC_NATIVE_PIP_RETURN_PASS");
    }
}
`);
    execFileSync("xcrun", ["clang", "-fobjc-arc", "-fblocks", "-framework", "Foundation", file, "-o", binary], { timeout: 30000, stdio: "pipe" });
    assert.match(execFileSync(binary, { timeout: 10000, encoding: "utf8" }), /RTC_NATIVE_PIP_RETURN_PASS/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
