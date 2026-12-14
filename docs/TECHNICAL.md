# 技术说明

[← 返回 README](../README.md)

仿照 wuxinxue.top 的零件配色器所做的本地项目：浏览装配体、点选任意零件改色、隐藏零件、导出当前配色的 3MF。现在挂着两套模型（方穹 47 件、猎弓 45 件），多模型目录与切换逻辑见下文。这里记录的是实现细节、字段对照和踩过的坑，功能概览看 README。

数据来自一份 Bambu Studio 打印工程（`data/source.3mf`，47 个制造零件 + 10 种耗材），配色方案、色卡与零件中文名取自参考站点的公开配置。

## 打开方式

双击 `启动.bat`（或在本目录执行 `python -m http.server 5178`），浏览器访问 <http://127.0.0.1:5178/index.html>；`?model=huntbow` 直接进猎弓。

> 页面用 ES Module + `fetch` 读本地数据，必须走 http，直接双击 `index.html` 会被浏览器的文件跨域策略拦住。

## 能做什么

| 操作 | 说明 |
| --- | --- |
| 浏览 | 拖动旋转、滚轮缩放、右键平移；正面 / 侧面 / 俯视 / 等轴测一键切换 |
| 选零件 | 点击模型或右侧清单；Shift 多选，双击隔离，点击空白取消 |
| 改色 | 24 色商品色卡、自定义取色 |
| 配色方案 | 4 套内置方案（樱花冰蓝 / 克莱因竞速 / 黑红机甲 / 高达参考）可直接套用；**改色会实时写回当前方案**，切走再切回不会丢；悬停卡片可把当前配色存进该方案；也可**存为新方案**（自定义最多 8 套、存本机 localStorage）；`重置` 弹确认框，确认后丢弃全部新增方案并恢复四套默认 |
| 方案色块 | 每张卡片下方 4 个色块是该方案的主色，按零件**表面积**加权取前四（不是按件数），所以「克莱因竞速」会以克莱因蓝打头，而不是一堆小螺丝的银灰 |
| 按颜色筛选 | 零件清单上方一排色块，点一下只看这个颜色的零件（再点「全部」取消）；颜色多时自动换行，不会藏在横向滚动里；点清单里任意色块等价于筛这个颜色 |
| 面板分区 | 右侧控制台分「配色」「零件清单」两个 tab，矮屏也不会互相挤压 |
| 同色全选 | 选中零件后点工具栏的「同色全选」，一键选中所有同色零件（当前选择是多色时按钮置灰） |
| 隐藏 | 清单里的眼睛图标、选区工具条的隐藏 / 隔离 / 显示全部，`H` 键快速隐藏；清单里双击一行等于隔离该零件 |
| 外露银管 | 只是装配示意件：不参与配色、不计入 47 件，只在**完整装配**时出现；爆炸或隔离单个零件时自动隐藏 |
| 爆炸图 | 面板滑杆或底部「爆炸图」按钮，0–100% 平滑展开；零件投影到初始视角平面上铺开，再按包围盒互相推挤到彼此不重叠（同参考站做法），展开时相机按实际零件包围盒退让，整机始终在画面内 |
| 撤销 | `Ctrl+Z` / `Ctrl+Shift+Z`，顶部工具条也有撤销 |
| 导出整套 3MF | 按当前配色改写原始工程的耗材槽位与耗材色表，几何、支撑、打印参数原样保留；**隐藏的零件会从 3MF 里彻底删除**（build 项、资源对象、盘内实例、盘 bbox 全清掉），拓竹里打开即不存在 |
| 拆分下载当前配色 | 同色零件各装一份工程，一色一个 3MF（命名 `方穹-01-卡特黄-14件.3mf`：序号即件数排序），全部打包成 ZIP 下载；每个文件只剩单一耗材槽、单一颜色，几何与打印参数仍取自原工程 |
| 导出单个零件 | 清单每行的下载按钮，按当前颜色生成只含该零件的 3MF，已摆到热床中心、贴平台 |
| 方案互传 | 导出 / 导入配色方案 JSON，配色也会自动存到本机 localStorage |

导出上限 16 种耗材（AMS 槽位上限）；超过 16 色时，使用最少的颜色会自动并入最接近的颜色，导出时会提示。拆分下载没有这个限制：每个文件只用 1 个槽位。

### 导出时改了哪些字段

拓竹的颜色有两份来源，只写一份会出现「分色区域对、颜色全错」：

- `Metadata/project_settings.config`：`filament_colour`、`filament_multi_colour`（新版拓竹渲染用这一份）、`filament_colour_type`、`filament_is_mixed`、`default_filament_colour` 等颜色字段全部改成同一组颜色，其余 `filament_*` / `nozzle_*` 数组对齐到实际槽位数；
- `Metadata/plate_*.json`：每盘的 `filament_colors` / `filament_ids` / `first_extruder` 按该盘实际用到的槽位重算；
- `Metadata/model_settings.config`：每个对象的 `extruder` 指向对应槽位（1 起始）；
- `3D/3dmodel.model`：隐藏零件的 `<item>` 与 `<object>` 一并移除，保证拓竹不会把它们当作空对象加载。

拆分包除此之外还会：丢掉没被这个颜色用到的 `3D/Objects/object_*.model` 几何文件、同步剪掉 `3D/_rels/3dmodel.model.rels` 里的引用、删除整机配色的盘缩略图（`Metadata/plate_*|top_*|pick_*.png`，避免拓竹里显示成别的颜色），并把工程标题写成「方穹 · 颜色名 · N 件」。包的每个条目名按 UTF-8 标记写入，Windows 解压不会乱码。

## 目录（多模型）

```
index.html                   页面结构
assets/style.css             界面样式
assets/app.js                三维交互、配色状态、模型切换、3MF 导出
vendor/                      three.js r169、OrbitControls、RoomEnvironment、fflate（全部本地）
data/index.json              模型清单：id / 名称 / 件数 / 尺寸，切换条读它
data/models/<id>/model.json  零件元数据（名称、3MF 对象 id、包围盒、爆炸向量）、色卡、预设
data/models/<id>/meshes.bin  网格二进制：每件 positions(float32) + indices(uint32)
data/models/<id>/source.3mf  原始打印工程（导出时改写它，不重新生成几何）
data/model-config.json       方穹参考站点的配色配置原始副本
tools/build.py               方穹烘焙：3MF + 装配 GLB → data/models/fangqiong/
tools/build_huntbow.py       猎弓烘焙：3MF 自带 assemble → 减面 → data/models/huntbow/
tools/source/                方穹的构建输入：装配预览 GLB、配色配置
```

`build_huntbow.py` 末尾的 `build_index()` 会扫描所有 `data/models/*/model.json` 重写 `data/index.json`，加模型不用手改清单。

### 前端怎么切模型

`boot()` 读 `index.json` → 决定当前模型（URL `?model=` 优先，其次 localStorage，最后第一个）→ `mountModel(id)`。`mountModel` 做四件事：拉 `model.json` + `meshes.bin`、`clearModel()` 把旧零件/地面/光池连同 geometry、material 一起 dispose、重建零件与面板、按 `modelMeta.defaultView` 取景。

两处容易漏：

- 地面光池这些「随模型尺寸变」的对象必须记在 `stageProps` 里，切换时从 scene 移除，否则每切一次叠一层；
- localStorage 的键要按模型分隔（`fangqiong-design-v1:<modelId>`、`fangqiong-presets-v1:<modelId>`），不然两套模型的配色会互相覆盖。

### 猎弓：从 3MF 的 assemble 还原装配

猎弓这份工程在拓竹里存了装配关系，`Metadata/model_settings.config` 的 `<assemble>` 下有 45 条 `assemble_item`，每条带 `transform`（3×4）和 `offset`（3）。

踩到的两个坑：

1. **object id ≠ 几何文件名**。`3D/3dmodel.model` 里每个 `<object id="N">` 只是 `<component p:path="/3D/Objects/object_M.model" objectid="K"/>` 的壳，M 与 N 无关（`object id=2` 的网格在 `object_62.model`）。按 N 去读 `object_N.model` 会错位，装配出来是一堆乱飞的零件。
2. **用 `offset`，别用 `transform` 的旋转**。`transform` 的平移与 `offset` 只差一个 Z 常量（约 99.5mm）；旋转部分除 4 件外都是单位阵。实测：只用 `offset` 平移，弓臂在底部正常展开；再叠加 `transform` 的旋转，4 个带旋转的零件会被转歪，整体变窄且弓臂不对。

减面用 `fast_simplification.simplify(..., target_reduction=0.72)`，133.8 万面 → 39 万面（7.0MB），低于 900 面的小件跳过。减面在装配变换之后做，避免按局部坐标算错尺度。

爆炸布局按模型自己的默认视角算：`build_huntbow.py` 把 `build.EXPLODE_VIEW` 改成正面 `(0.02, 0.05, 1)` 再调 `layout_explode()`。方穹是 iso 视角，两套视图不能共用同一份爆炸向量，否则换视角看会互相穿插。

### 爆炸布局是怎么算的

`tools/build.py` 里的 `layout_explode()`：把每个零件的包围盒投影到初始视角（`EXPLODE_VIEW`，与前端 `VIEWS.iso` 一致）的平面上，先按 2.0 倍铺开，再给每个零件一个黄金角错位，然后两两比较投影矩形的重叠量，沿重叠更小的轴互相推开，直到所有零件（含间隙）都不相交。位移只发生在视平面内、深度不变，所以默认视角看过去是一张完全散开的爆炸图；换个视角看也不会互相穿插。

## 关于几何

**方穹**原始 3MF 里的 `assemble` 数据是散开摆放的，无法还原装配形态；装配位置取自参考站点发布的精简预览模型（约 15 万面，原网格约 100 万面）。**猎弓**的 `assemble` 是完整的，直接从文件还原（见上文）。所以：

- 预览是**轻量代理网格**，只用于看形状和配色；
- 导出的 3MF 用**原始工程的完整几何**，不做任何简化，可直接影响打印。

`tools/build.py` 需要 `numpy` 与 `DracoPy`（`python -m pip install DracoPy`），只在换模型时用得到，日常使用不需要 Python 包。

## 调试接口

页面暴露了 `window.fangqiong`（`state`、`buildExport3MF()`、`buildSplitBundle()`、`splitGroups()`、`part3MF()`、`camera` 等），方便用脚本批量验证配色和拆分导出结果。
