# 数字阅片软件（增强版）

[![License: MIT](https://img.shields.io/badge/License-MIT-2ea44f.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-20-47848f.svg?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Vanilla JS](https://img.shields.io/badge/Vanilla%20JS-zero%20deps-f7df1e.svg)]()

> **EN:** An Electron slide viewer with ROI annotation, measurement, IHC-PA quantification, analysis records, Excel export and snapshots.

基于 Electron 的数字切片 / 显微图片阅片与定量工具，对标塞维尔 Saiviewer / AIpathwell 的「分析框 + 标注 + IHC 定量 + 快照」能力。

业务代码为纯 HTML / CSS / JS（无框架、无外部依赖），运行在 Electron 20.0.3 外壳中。

> 版本：v1.1.0

## 界面预览

![IHC 定量分析界面](docs/screenshot-analysis.png)

*多边形 ROI 勾画（支持抠除区）+ 右侧 IHC-PA 定量面板：面积、阳性比、平均 OD、IOD 实时计算。*

![标注与交互](docs/screenshot-annotate.png)

*矩形 / 多边形 ROI（含抠除区）、测距与右侧属性面板。*

## 功能

- **浏览**：打开图片 / 文件夹，缩放平移、旋转、标尺、导航缩略图
  支持 `jpg / jpeg / png / webp / bmp / gif / tif / tiff`
- **标注**：矩形、固定矩形、椭圆、固定圆、多边形、自由绘制、直线、箭头、测距
  支持抠除区（evenodd）、旋转框掩膜、已分析红框
- **IHC-PA 定量**：组织面积、阳性面积、阳性率、平均 OD、IOD、面密度、H-score、IRS
- **分析记录**：记录列表与 Excel 导出
- **快照**：PNG / JPG / TIFF
- **数据持久化**：标注随图自动保存为同名 `.rois.json` 侧车文件

完整操作说明见 [`使用说明_数字阅片软件增强版.md`](./使用说明_数字阅片软件增强版.md)，
与塞维尔软件的功能对照及逆向记录见 [`RE报告_数字阅片软件_vs_塞维尔Saiviewer.md`](./RE报告_数字阅片软件_vs_塞维尔Saiviewer.md)。

## 目录结构

```
src/
├─ main.js              Electron 主进程（窗口、文件读写、导出、菜单）
├─ preload.js           IPC 桥接
├─ package.json
└─ renderer/
   ├─ index.html        页面骨架
   ├─ css/style.css
   ├─ js/
   │  ├─ app.js         应用主控与状态
   │  ├─ roi.js         ROI 绘制与命中检测
   │  ├─ analysis.js    IHC-PA 定量算法
   │  ├─ export.js      Excel / 快照导出
   │  ├─ geom.js        几何与多边形工具
   │  └─ util.js
   └─ vendor/           utif.js（TIFF 解码）、xlsx.full.min.js
build.js               打包脚本：src → resources/app.asar 并组装可运行目录
```

## 构建与运行

仓库只包含源码。完整可执行目录（`dist/数字阅片软件/`，约 190MB）需要本地自备原版 Electron 外壳与运行时：

1. 准备原版 `数字阅片软件.exe` 及 Electron 20.0.3 win32-x64 运行时，放到 `work/electron_runtime/`；
2. 安装 `@electron/asar` 到 `work/pack/`；
3. 设置环境变量 `ORIG_EXE` 指向原版 exe，执行 `node build.js`，产物输出到 `dist/数字阅片软件/`。

## 自检

主进程支持回归自检模式（不落盘）：

```bash
数字阅片软件.exe --selftest
# 或指定步骤
set APP_SELFTEST_STEPS=load,rois,poly,analyze,exports,snapshot
```

## 已知限制

- 未实现 IF 荧光通道 / 共定位，SA 空间分析，细胞分割（PN / NPN / CPN），SVS / MRXS 格式，安装包制作。


---

## ⭐ 支持这个项目

如果它帮你省下了时间，欢迎点个 **Star**，也欢迎提 Issue 或 PR —— 这能让更多需要它的人看到。

- License: [MIT](./LICENSE)
