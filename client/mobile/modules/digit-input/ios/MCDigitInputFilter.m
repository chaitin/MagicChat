#import "MCDigitInputFilter.h"
#import <React/RCTBackedTextInputDelegate.h>
#import <React/RCTBackedTextInputViewProtocol.h>
#import <objc/runtime.h>

@interface MCDigitInputFilter ()
@property(nonatomic, weak) id<RCTBackedTextInputDelegate> original;
@property(nonatomic, weak) UIView *owner;
@property(nonatomic) NSInteger tag;
@end

@implementation MCDigitInputFilter

+ (void)attach:(UIView *)view
{
  static char key;
  for (UIView *child in view.subviews) {
    if (![child isKindOfClass:UITextField.class] || ![child conformsToProtocol:@protocol(RCTBackedTextInputViewProtocol)]) continue;
    id<RCTBackedTextInputViewProtocol> input = (id)child;
    id<RCTBackedTextInputDelegate> delegate = input.textInputDelegate;
    if (!delegate) return;
    MCDigitInputFilter *filter = objc_getAssociatedObject(child, &key);
    if (!filter || delegate != (id)filter) {
      filter = [self new];
      filter.original = delegate;
      objc_setAssociatedObject(child, &key, filter, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
      input.textInputDelegate = (id)filter;
    }
    filter.owner = view;
    filter.tag = view.tag;
    return;
  }
}

// 只改本次插入的内容，长度截断、光标和编辑事件仍交给原生 RN 输入框。
- (NSString *)textInputShouldChangeText:(NSString *)text inRange:(NSRange)range
{
  if (text.length && self.owner.tag == self.tag) {
    NSCharacterSet *invalid = [NSCharacterSet characterSetWithCharactersInString:@"0123456789"].invertedSet;
    text = [[text componentsSeparatedByCharactersInSet:invalid] componentsJoinedByString:@""];
    if (!text.length) return nil;
  }
  return [self.original textInputShouldChangeText:text inRange:range];
}

- (BOOL)respondsToSelector:(SEL)selector
{
  return [super respondsToSelector:selector] || [self.original respondsToSelector:selector];
}

- (id)forwardingTargetForSelector:(SEL)selector
{
  return self.original;
}
@end
