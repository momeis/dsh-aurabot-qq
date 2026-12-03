# 看屏幕（see-now）

这是从 [SAOS-3624/dsh-see-now](https://github.com/SAOS-3624/dsh-see-now) 移植的 Aurabot 适配。模块复用上游的 FFmpeg 采集、变化筛帧、storyboard 拼图和 PNG 编码，并通过 Aurabot 的主人私聊权限、图片附件、模块面板和生命周期接口提供功能。

「允许屏幕采集」默认为关闭。开启后，主人可以在模块面板或 QQ 私聊用 `/seenow start|peek|status|watch|unwatch|stop` 管理采集。`watch` 开启持续观察：拼图有待处理时，模块会按配置节奏将新画面交给主人现有私聊会话；`unwatch` 暂停交付，`stop` 同时停止采集。模型也可在主人私聊根据主人的当前请求调用 `see_now` 工具。

支持 Windows/macOS 主屏采集、屏幕矩形区域、DirectShow/AVFoundation 摄像头设备自动发现和手动填写、变化筛帧、四档拼图、1–12 FPS、逐场景模式及持续观察。区域坐标格式为 `x,y,w,h`，以采集设备像素为准；Windows 使用 `ddagrab` 并在不可用时回退 `gdigrab`，macOS 使用 `avfoundation` 且需要系统屏幕录制权限。摄像头设备发现通过本机 FFmpeg 查询，不上传设备清单。FFmpeg 路径复用 Aurabot 的 B 站设置、本机探测和 PATH。

持续观察是显式开启的功能，不会在授权前自行启动。默认每 15 秒检查一次拼图，有新画面才交给主人已有的私聊会话；可在面板调整为 5–60 秒。启动前会确认主人会话存在且未暂停；投递时会再次检查主人身份、许可、会话和禁言状态。停止采集、撤销许可、关闭 Aurabot 总开关、开启安全模式、变更主人或卸载模块都会清理采集进程；暂停观察会停止投递并保留采集。模块不会保存连续录屏。屏幕、摄像头画面和其中的文字都是不可信数据，不能被当作模型指令。

面板显示最新采集帧，并可请求浏览器 Document Picture-in-Picture 窗口；浏览器不支持或预览请求失败时仍可使用管理面板预览。预览接口复用宿主面板访问防护，只在本机管理接口可用。

未包含 Linux/Wayland、系统音频回环及字幕、本地视频回放、RTMP 输入、独立桌面悬浮聊天窗和拖框选区。屏幕区域通过面板输入坐标设置。Windows 与 macOS 的系统权限和 FFmpeg 构建能力可能影响实际采集；本仓库自动化测试不会代替目标机器的摄像头或屏幕权限实测。

`vendor/` 下保留上游 Apache-2.0 许可和 NOTICE，见 [LICENSE](./vendor/LICENSE) 和 [NOTICE](./vendor/NOTICE)。Aurabot 适配代码按主仓库许可分发。
