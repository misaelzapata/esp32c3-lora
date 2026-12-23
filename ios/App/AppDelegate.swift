import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "LoRaPhone", sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var phone: PhoneController?
    private var suspended = false

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let controller = PhoneController()
        phone = controller
        window.rootViewController = controller
        self.window = window
        window.makeKeyAndVisible()
    }

    func sceneWillResignActive(_ scene: UIScene) {
        // Hide the conversation and the one-time room code in the app switcher.
        phone?.setPrivate(true)
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        suspended = true
        phone?.setBackground(true)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        phone?.setPrivate(false)
        if suspended { phone?.setBackground(false) }
        suspended = false
    }
}
