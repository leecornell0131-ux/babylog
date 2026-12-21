import UIKit

// 아기로그 아이폰 앱.
// 화면은 갤럭시 앱과 똑같이 웹앱(GitHub Pages)을 그대로 띄움.
// 그래서 웹앱을 고치면 이 앱도 다시 설치하지 않고 다음에 열 때 같이 바뀜.
// 위젯·잠금화면 타이머만 아이폰 기능으로 덧붙임 (BabylogWidget, NativeSync).
//
// 화면(창)은 SceneDelegate가 만듦. iOS 27부터는 이 방식(UIScene)이 아니면 앱이 켜지자마자 꺼짐
// (최신 Xcode로 만든 앱. 애플 심사 2.1(a), 12/21). 창 만드는 코드를 여기로 되돌리지 말 것.
@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    // 웹앱 화면은 앱에 하나. 화면 없이 뒤에서 켜졌을 때(애플워치 기록·음성 명령)도 웹앱이 떠 있어야 기록을 넣을 수 있어서
    // 창이 아니라 여기서 들고 있음
    private(set) lazy var webController = WebViewController()

    static var current: AppDelegate? { UIApplication.shared.delegate as? AppDelegate }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        NativeSync.register()
        WatchLink.shared.start()
        webController.loadViewIfNeeded()
        NotificationCenter.default.addObserver(forName: PendingAction.note, object: nil, queue: .main) { [weak self] _ in self?.runPending() }
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        // 바깥 모니터용 화면은 따로 만들지 않음 (그대로 두면 iOS가 휴대폰 화면을 비춰 줌)
        if connectingSceneSession.role == .windowApplication { c.delegateClass = SceneDelegate.self }
        return c
    }

    // 위젯 버튼으로 누른 기록을 웹앱에 넣음 (SceneDelegate가 앱이 열릴 때 부름)
    func runPending() {
        guard let p = PendingAction.take() else { return }
        webController.runAction(p.action, at: p.at)
    }
}
