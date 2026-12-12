import { webview } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { HousekeeperBridge } from './HousekeeperBridge';
import { ServerOrigin } from './ServerOrigin';

@Entry
@Component
struct Index {
  private context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
  private store: preferences.Preferences = preferences.getPreferencesSync(this.context, { name: 'configuration' });
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: HousekeeperBridge = new HousekeeperBridge(this.context, () => { this.editServer(); });
  @State origin: string = '';
  @State current: string = '';
  @State address: string = '';
  @State message: string = '';
  @State busy: boolean = false;

  aboutToAppear(): void {
    this.current = ServerOrigin.parse(this.store.getSync('server', '') as string);
    this.address = this.current;
    this.origin = this.current;
  }

  private editServer(): void {
    this.address = this.current;
    this.message = '';
    this.origin = '';
  }

  onBackPress(): boolean {
    if (!this.origin) return false;
    if (this.controller.accessBackward()) {
      this.controller.backward();
    } else {
      this.editServer();
    }
    return true;
  }

  private confirmAddress(): void {
    const origin = ServerOrigin.parse(this.address);
    if (!origin) {
      this.message = '请填写有效的 IP 或域名，不含路径、参数或账号。仅支持 HTTPS。';
      return;
    }
    if (origin === this.current) {
      this.origin = origin;
      return;
    }
    const warning = this.current ? '\n\n切换后将清除本机的旧登录信息和本地提醒。' : '';
    AlertDialog.show({
      title: this.current ? '切换家庭服务器？' : '信任这台家庭服务器？',
      message: origin + '\n\n这台服务器将提供应用页面并接收登录信息。请向户主核实完整地址。' + warning,
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '确认连接', action: () => { this.connect(origin); } }
    });
  }

  private async connect(origin: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const current = this.store.getSync('server', '') as string;
      if (current && current !== origin) {
        const reply = await this.bridge.clearReminders();
        if (reply !== '{"ok":true}') {
          this.message = '旧提醒清理失败，请确认系统通知权限后重试。';
          return;
        }
        webview.WebCookieManager.clearAllCookiesSync();
        webview.WebStorage.deleteAllData();
      }
      this.store.putSync('server', origin);
      await this.store.flush();
      this.current = origin;
      this.address = origin;
      this.message = '';
      await this.bridge.requestPermission();
      this.origin = origin;
    } catch {
      this.message = '无法保存设置，请稍后重试。';
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column() {
      if (this.origin !== '') {
        Web({ src: this.origin + '/', controller: this.controller })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(false)
          .mixedMode(MixedMode.None)
          .javaScriptProxy({
            object: this.bridge,
            name: 'HousekeeperBridge',
            methodList: ['getPlatformInfo', 'showNotification', 'scheduleLocalReminder', 'cancelLocalReminder', 'clearReminders', 'changeServer'],
            controller: this.controller,
            permission: ServerOrigin.permission(this.origin)
          })
          .onLoadIntercept((event) => {
            if (!event) return true;
            return !ServerOrigin.allows(this.origin, event.data.getRequestUrl());
          })
          .onErrorReceive((event) => {
            if (event && event.request.isMainFrame()) {
              this.origin = '';
              this.message = '无法安全连接。请检查网络、服务器地址和 HTTPS 证书。';
            }
          })
          .width('100%')
          .height('100%')
      } else {
        Column({ space: 18 }) {
          Image($r('app.media.house')).width(62).height(62).borderRadius(16)
          Text($r('app.string.app_name')).fontSize(30).fontWeight(FontWeight.Bold).fontColor('#16483F')
          Text('设置这台手机连接的家庭服务器。填写可信的 IP 或域名，可带端口。应用会使用 HTTPS，证书必须有效。')
            .fontColor('#35584F').fontSize(16)
          TextInput({ text: this.address, placeholder: '192.0.2.1:8443 或 home.example.com' })
            .height(52).backgroundColor('#FFFFFF').borderRadius(12)
            .onChange((value: string) => { this.address = value; })
          if (this.message) {
            Text(this.message).fontSize(14).fontColor('#A43117')
          }
          Button('连接家庭服务器').width('100%').height(50)
            .enabled(!this.busy).backgroundColor('#185E54')
            .onClick(() => { this.confirmAddress(); })
          if (this.current) {
            Button('返回当前服务器').width('100%').height(50)
              .enabled(!this.busy).backgroundColor('#E0EFEA').fontColor('#185E54')
              .onClick(() => { this.origin = this.current; })
          }
          Text('在首页按返回键可重新设置。切换服务器会清除本机的旧登录信息和提醒。')
            .fontColor('#57726B').fontSize(13)
        }
        .width('100%').padding(26).constraintSize({ maxWidth: 480 })
        .alignItems(HorizontalAlign.Start)
      }
    }
    .justifyContent(FlexAlign.Center)
    .width('100%').height('100%')
    .backgroundColor('#F5F9F8')
  }
}
