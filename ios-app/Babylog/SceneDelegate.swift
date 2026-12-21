import UIKit

// 앱 화면(창) 하나를 만들고, 화면이 켜지고 꺼질 때·위젯 버튼·Siri 단축어로 열릴 때를 받음.
// 예전엔 AppDelegate가 하던 일. iOS 27부터 이 방식(UIScene)이 필수라 옮김 (애플 심사 2.1(a), 12/21).
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene, session.role == .windowApplication, let app = AppDelegate.current else { return }
        let w = UIWindow(windowScene: windowScene)
        w.rootViewController = app.webController
        w.makeKeyAndVisible()
        window = w
        // 앱이 꺼져 있다가 위젯 버튼·Siri 단축어로 켜진 경우
        openURLs(connectionOptions.urlContexts)
        for a in connectionOptions.userActivities { run(a) }
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        window?.rootViewController = nil
        window = nil
    }

    // 위젯 버튼으로 누른 기록 (앱이 열릴 때, 늦게 저장된 경우를 위해 조금 뒤에도 한 번 더)
    func sceneDidBecomeActive(_ scene: UIScene) {
        AppDelegate.current?.runPending()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { AppDelegate.current?.runPending() }
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        NativeSync.schedule()
    }

    // 위젯·잠금화면 버튼 (babylog://do/동작)
    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        openURLs(URLContexts)
    }

    // 설정 > 음성 명령에서 만든 "루나 깼어" 같은 Siri 단축어 (VoiceSettings.swift)
    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        run(userActivity)
    }

    private func openURLs(_ contexts: Set<UIOpenURLContext>) {
        for c in contexts {
            let url = c.url
            guard url.scheme == "babylog", url.host == "do" else { continue }
            AppDelegate.current?.webController.runAction(url.lastPathComponent, at: Date())
        }
    }

    private func run(_ activity: NSUserActivity) {
        guard let c = VoiceCommand.find(activity.activityType) else { return }
        Task { @MainActor in await c.run() }
    }
}
