# 看屏幕（see-now）

这是从 [SAOS-3624/dsh-see-now](https://github.com/SAOS-3624/dsh-see-now) 移植的 Aurabot 适配。模块复用上游的 FFmpeg 采集、变化筛帧、storyboard 拼图和 PNG 编码，并通过 Aurabot 的主人私聊权限、图片附件、模块面板和生命周期接口提供功能。

「允许屏幕采集」默认为关闭。开启后，主人可以在模块面板或 QQ 私聊用 `/seenow start|peek|status|watch|unwatch|stop` 管理采集。`watch` 开启持续观察：拼图有待处理时，模块会按配置节奏将新画面交给主人现有私聊会话；`unwatch` 暂停交付，`stop` 同时停止采集。模型也可在主人私聊根据主人的当前请求调用 `see_now` 工具。

支持 Windows/macOS 主屏采集、Linux 桌面 portal 采集、主屏区域拖框、DirectShow/AVFoundation 摄像头设备自动发现和手动填写、变化筛帧、四档拼图、1–12 FPS、逐场景模式及持续观察。Windows 使用 `ddagrab` 并在不可用时回退 `gdigrab`，macOS 使用 `avfoundation` 且需要系统屏幕录制权限；Linux 通过 xdg-desktop-portal、PipeWire 和 GStreamer 获取屏幕授权，授权 token 保存在模块专属数据目录。摄像头设备发现通过本机 FFmpeg 查询，不上传设备清单。FFmpeg 路径复用 Aurabot 的 B 站设置、本机探测和 PATH。

另支持本机视频文件播放（实时速率、暂停/恢复、跳转）、OBS 推流（本机回环 RTMP 输入），以及 Windows WASAPI 或 Linux PipeWire/PulseAudio 系统输出回环采集与语音识别字幕。声音字幕默认关闭；启用后需要 Windows 上的 `pyaudiowpatch` 或 Linux 上的 `pactl` 与 FFmpeg pulse 输入，以及 Aurabot「语音输入」识别服务。拖框选择需要本机 Python tkinter；Linux 需先启动 portal 屏幕采集并完成授权，以便按采集流坐标换算区域。

持续观察是显式开启的功能，不会在授权前自行启动。默认每 15 秒检查一次拼图，有新画面才交给主人已有的私聊会话；可在面板调整为 5–60 秒。启动前会确认主人会话存在且未暂停；投递时会再次检查主人身份、许可、会话和禁言状态。停止采集、撤销许可、关闭 Aurabot 总开关、开启安全模式、变更主人或卸载模块都会清理采集进程；暂停观察会停止投递并保留采集。模块不会保存连续录屏。屏幕、摄像头画面和其中的文字都是不可信数据，不能被当作模型指令。

面板显示最新采集帧，并可请求浏览器 Document Picture-in-Picture 悬浮预览。面板还可打开独立桌面聊天窗，窗口通过本机 Python/Tk 界面把输入送入现有主人私聊会话，并显示该会话回复；主人权限、会话或模块许可变化时会关闭。聊天窗支持托盘隐藏与恢复、弹幕显示、暂停持续观察、聊天历史、麦克风按需采集及磨砂/纯色/实时玻璃背景。麦克风需要在所选 Python 环境安装 `sounddevice` 和 `numpy`，并且只在悬浮窗内主动点击后采集；音频片段交给 Aurabot「语音输入」服务识别，不在浮窗单独保存识别结果。可在面板配置窗口与麦克风使用的 Python 路径、输入设备及背景样式。

Linux 屏幕授权、实际摄像头设备、Tk 桌面聊天窗和系统回环字幕依赖运行环境及系统权限；本仓库自动化测试不会代替目标机器的图形桌面、摄像头、屏幕录制或声音设备实测。OBS RTMP 只监听 `127.0.0.1`，不应将端口转发到公网。

桌面聊天窗需要 Python Tk、`mss`、`numpy` 和 `Pillow`；麦克风还需要 `sounddevice`。这些是运行时 Python 依赖，不会随模块捆绑安装。`live` 玻璃背景需要桌面屏幕抓取权限；GPU 渲染依赖为可选项，缺少时会回落到 CPU。

`vendor/` 下保留上游 Apache-2.0 许可和 NOTICE，见 [LICENSE](./vendor/LICENSE) 和 [NOTICE](./vendor/NOTICE)。`floating/` 中的桌面窗口、托盘和玻璃渲染源也来自上游 Apache-2.0；Aurabot 适配层和麦克风转发 worker 按主仓库许可分发。
