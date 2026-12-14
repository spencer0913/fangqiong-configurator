# 3MF 零件配色器 · 方穹 / 猎弓

一个跑在浏览器里的 3D 打印件配色工具。内置两套模型——47 件的**方穹**、45 件带装配关系的**猎弓 mod**。点哪件改哪件颜色，隐藏不要的零件，最后导出**能直接在 Bambu Studio / 拓竹打印机里打开、切片、打印的 3MF**。

纯前端：无后端、无构建步骤、无网络请求。下载解压，双击 `启动.bat` 就能用。

![主界面](docs/preview-main.jpg)

## 它解决什么问题

配色器本身不稀奇，多数止步于「在网页上看起来好看」。这个项目的重点是**导出**——改完的颜色是直接写回原始 3MF 工程的，拓竹打开后分区和颜色与网页一致，不需要再手工去设置里对一遍。

- 导出使用**原始工程的完整几何**，不做任何简化，可直接影响打印
- 隐藏的零件在 3MF 里被**物理删除**，不是隐藏图层，拓竹加载时压根不存在
- 支持**按颜色拆包**：一种颜色一个 3MF、一个耗材槽，不必为多色打印反复换料

## 内置两个模型

| 模型 | 件数 | 装配来源 | 默认视角 |
| --- | --- | --- | --- |
| 方穹 | 47 | 参考站发布的精简预览网格（原 3MF 的 assemble 是散开的） | 等轴测 |
| 猎弓 mod | 45 | **3MF 自带的 `<assemble>` 结构**，逐件还原装配位置 | 正面 |

左上角一键切换，地址栏会跟着变成 `?model=huntbow`，可以直接分享某个模型的链接。两套模型的**配色、方案、隐藏状态各自独立**，切来切去不会串。

![猎弓](docs/preview-huntbow.jpg)

## 功能

**模型**

- 左上角切换模型，进度条重新走一遍，视角按模型自动取景
- 每个模型的配色、方案、隐藏件分开存在本机，互不影响

**浏览与选择**

- 左键旋转、滚轮缩放、右键平移；正面 / 侧面 / 俯视 / 等轴测一键到位
- 点击模型或右侧清单选中零件，`Shift` 多选，双击隔离单件，点空白取消
- 爆炸图滑杆 0–100%，零件在视平面内铺开并互相推开，不会互相穿插

**配色**

- 24 色商品色卡 + 自定义取色器；猎弓额外补了 4 个原厂耗材色（原厂黑 / 紫 / 绿 / 橙）
- 内置 4 套方案：方穹是樱花冰蓝 / 克莱因竞速 / 黑红机甲 / 高达参考，猎弓是原厂五色 / 黑金战术 / 赤烬 / 极地蓝
- 改色**实时写回当前方案**，切走再切回不会丢；刷新页面后内置方案还原，自定义方案保留
- 方案卡片下方的色块按零件**表面积**加权取前四，看到的就是这套配色真正的「主色」
- 自定义方案最多 8 套，可增删；方案支持导出 / 导入 JSON 互传
- `Ctrl+Z` / `Ctrl+Shift+Z` 撤销重做

**零件管理**

- 右侧控制台分「配色」「零件清单」两个 tab，矮屏也不会互相挤压
- 清单支持搜索、按颜色筛选（色块数量多时自动换行）
- 「同色全选」一键选中当前颜色的全部零件；眼睛图标 / `H` 键隐藏，工具栏可显示全部
- 方穹外露的金属管是装配示意件：不计入 47 件、不参与配色，只在完整装配时出现

**导出**

- 整套 3MF：当前配色 + 当前可见零件
- 拆分下载：按颜色分包成 ZIP，文件名带序号与件数（`猎弓-mod-01-原厂黑-14件.3mf`）
- 单个零件：清单每行的下载按钮，自动摆到热床中心并贴平台

超过 16 色时（AMS 槽位上限），使用最少的颜色会并入最接近的颜色并给出提示；拆分下载不受此限制。

## 截图

爆炸图 —— 方穹 47 件完全散开，按件定位、逐件上色：

![爆炸图](docs/preview-explode.jpg)

猎弓爆炸图 —— 装配位置来自 3MF，散开时仍能看出原结构：

![猎弓爆炸图](docs/preview-huntbow-explode.jpg)

零件清单 —— 按颜色筛选，双击隔离：

![零件清单](docs/preview-huntbow-parts.jpg)

配色方案 —— 卡片带选中态，色块按表面积取前四：

![克莱因竞速](docs/preview-klein.jpg)

## 快速开始

```bash
git clone https://github.com/spencer0913/fangqiong-configurator.git
cd fangqiong-configurator
```

Windows 下双击 `启动.bat`；或任意平台执行：

```bash
python -m http.server 5178 --bind 127.0.0.1
```

然后打开 <http://127.0.0.1:5178/index.html>。想直接进某个模型就加参数：`?model=huntbow`。

> 页面用 ES Module + `fetch` 读本地数据，必须走 http。直接双击 `index.html` 会被浏览器的文件跨域策略拦下。

不需要 npm、不需要打包、不需要联网。`vendor/` 里已经放好了 three.js r169、OrbitControls、RoomEnvironment 和 fflate。

## 猎弓的装配是怎么还原的

拓竹把「装配结构」存在 `Metadata/model_settings.config` 的 `<assemble>` 里，45 条 `assemble_item` 各带 `transform` 和 `offset`。这里有两个坑：

1. **几何文件编号和对象编号不是一回事**——`3D/3dmodel.model` 里的 `object id="2"` 只是个引用，真正的网格在 `object_62.model` 里（`<component p:path=... objectid=1>`）。按文件名去取 `object_2.model` 会整体错位，装配出来是一堆乱飞的零件。
2. **`transform` 里的平移与 `offset` 差一个 Z 常量**，而 `transform` 的旋转部分对绝大多数零件是单位阵。用 `offset` 直接平移即可还原，多转一次反而会把弓臂转歪。

`tools/build_huntbow.py` 按 `p:path` 建映射、读 `offset`、减面到约 39 万面（原 133.8 万），再按**模型自己的默认视角**算爆炸布局。导出仍然用原始 3MF 的完整几何。

## 加一个自己的模型

1. 在 `data/models/<id>/` 放三样：`model.json`（零件元数据 + 色卡 + 方案）、`meshes.bin`（几何）、`source.3mf`（原始工程）；
2. 跑 `python tools/build_huntbow.py` 会自动重写 `data/index.json`（扫描 `data/models/*/model.json`）；
3. 刷新页面，新模型就出现在左上角的切换条里。

`meshes.bin` 的格式很简单：每件先是 `verts × 3` 个 float32 顶点，紧接着 `tris × 3` 个 uint32 索引，`model.json` 里用 `offset` 指向这一段。

## 导出时动了 3MF 的哪些字段

拓竹的颜色有两份来源，只写一份就会出现经典的「分色区域对、颜色全错」。所以导出时这几个地方要同步改：

| 文件 | 改什么 |
| --- | --- |
| `Metadata/project_settings.config` | `filament_colour`、`filament_multi_colour`（新版渲染实际读这份）、`filament_colour_type`、`filament_is_mixed` 等颜色字段 |
| `Metadata/plate_*.json` | 每盘的 `filament_colors` / `filament_ids` / `first_extruder` |
| `Metadata/model_settings.config` | 每个对象的 `extruder` 指向对应槽位 |
| `3D/3dmodel.model` | 隐藏零件的 `<item>` 与 `<object>` 一并移除 |

拆分包还会丢掉未使用的 `3D/Objects/object_*.model`、同步剪掉 rels 引用、删除会残留旧配色的盘缩略图，条目名按 UTF-8 标记写入（Windows 解压不乱码）。

细节见 [docs/TECHNICAL.md](docs/TECHNICAL.md)。

## 目录

```
index.html                页面结构
assets/style.css          界面样式
assets/app.js             三维交互、配色状态、模型切换、3MF 导出
vendor/                   three.js r169 / OrbitControls / RoomEnvironment / fflate
data/index.json           模型清单（左上角切换条读它）
data/models/fangqiong/    方穹：model.json + meshes.bin + source.3mf
data/models/huntbow/      猎弓：同上（45 件，39 万面）
data/model-config.json    方穹色卡与方案的上游副本
tools/build.py            方穹烘焙：装配 GLB → model.json + meshes.bin
tools/build_huntbow.py    猎弓烘焙：3MF assemble → 减面 → 预览数据
docs/                     截图与技术文档
```

## 关于几何

- **预览**是轻量网格（方穹 15.3 万面、猎弓 39 万面），只用于看形状和配色；
- **导出**用原始工程的完整几何，一个三角面都不改。

两个模型的装配形态来源不同：方穹原 3MF 的 `assemble` 是散开的，装配位置取自参考站发布的预览模型；猎弓的 `assemble` 是完整的，直接从文件还原。`tools/` 下的脚本只在换模型时用得到，猎弓烘焙依赖 `numpy` 与 `fast_simplification`，方穹烘焙依赖 `numpy` 与 `DracoPy`。

## 已知限制

- 桌面优先，窄屏（<860px）下控制台会收起，仅适合临时查看
- 预览网格做过减面，毫米级细节与实打件有差异
- 猎弓原工程没有 `Metadata/plate_*.json`，导出后拓竹会按 `model_settings.config` 的盘信息重建
- 只有「按颜色分包」，暂未支持按零件分组或自定义分组
- 配色方案存在浏览器 localStorage（按模型分键），换浏览器需用 JSON 导出 / 导入迁移

## 致谢与授权

- 代码可自由阅读、修改、自用。
- 示例模型（`data/models/*/source.3mf`、`meshes.bin`）来自个人打印工程与第三方公开预览资源，**不随代码一并授权**，仅供本地学习演示；如需商用或再分发，请自行确认模型本身的版权。
- 方穹的交互与配色方案参考：<https://wuxinxue.top/configurator.html?model=fangqiong>
- 依赖：[three.js](https://threejs.org/)（MIT）、[fflate](https://github.com/101arrowz/fflate)（MIT）
