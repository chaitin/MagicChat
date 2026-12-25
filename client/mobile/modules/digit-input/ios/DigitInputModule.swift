import ExpoModulesCore
import UIKit

public final class DigitInputModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MagicChatDigitInput")

    Function("attach") { (tag: Int) in
      DispatchQueue.main.async { [weak self] in
        guard let view = self?.appContext?.findView(withTag: tag, ofType: UIView.self) else { return }
        MCDigitInputFilter.attach(view)
      }
    }
  }
}
