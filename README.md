# CU Viewer

面向 CU 开发者、技术实施和测试人员的只读本地结果查看器，将原始 PDF/图片与保存的 Azure Content Understanding（CU）Analyze JSON 或本地 Label JSON 并排展示，提供 Studio 式结果查阅、标签对照和来源定位。当前 Go azd 开发分支内嵌完整生产页面，刷新资源需要重新构建扩展；其他语言宿主可使用 Release 静态资源，TypeScript 宿主也可通过 npm package 集成同一 React 组件。

本仓库只维护前端组件、演示和 Release/npm 交付，不再发行 Python 宿主、命令或 API。组件只负责渲染：不调用 Analyze、不认证、不上传、不管理 analyzer 或轮询 LRO，也不依赖 CU SDK。各语言 CLI 自己负责取得源文件和结果、资源准备、只读本地服务、浏览器启动和退出生命周期。

## 文档入口

- **本文**：启动、使用、资源交付、当前限制和验证命令。
- [需求](docs/requirements.md)：当前 cu-cli Viewer 的交付范围和已确认行为。
- [开发计划（English）](docs/dev-plan.md#ui-redesign-react-migration)：原型对齐的 React UI 迁移阶段、依赖、验收矩阵与交付门禁；同一文档保留完整架构及既有交付记录。
- [UI 改造需求与独立原型](docs/ui-redesign/requirements.md)：已确认的视觉、交互和真实源文件边界；React 已按原型迁移，当前功能／单测／视觉验证及历史消费端验收范围见开发计划，尚未正式发布本轮安装包。

## 代码结构

| 位置 | 职责 |
| --- | --- |
| [frontend/src](frontend/src) | 共用查看组件；model 负责解析，source 负责文档渲染与几何，interaction 负责选择与导航，components 负责界面。单元测试与模块相邻。 |
| [frontend/app](frontend/app) | 多语言宿主共用的 Release 浏览器入口，不含演示样本。 |
| [frontend/demo](frontend/demo) | 本地开发、演示和浏览器测试宿主，不进入 Release 静态资源。 |
| [frontend/tooling](frontend/tooling) | 前端构建时的 PDF/HEIF 资源插件。 |
| [scripts](scripts) | 跨语言打包导出、资源生成与交付验证。 |
| [tests](tests) | 共享样本、端到端/安装包测试与导出器回归。 |

保留一个 npm 项目，以下命令仍从仓库根目录执行。构建产物、依赖和缓存不属于源码或需提交的发行资源；资源及许可证保留规则见[开发计划](docs/dev-plan.md#repository-responsibilities)。

<a id="run-the-prototype"></a>
## 本地运行

需要 Node.js `^22.13.0 || ^24.0.0 || >=26.0.0`，在仓库根目录执行：

```powershell name="启动演示"
npm ci --ignore-scripts
npm run dev
```

打开 <http://127.0.0.1:5173/>。选择 PDF／Receipt PNG／Large PDF／PDF + Labels／Multi-page Invoice 使用项目内置样本，或分别选择本地源文件和保存的 JSON；不产生新的 CU 调用。文件选择属于演示宿主，不是组件公开 API。

本地标签通过顶部 **Labels** 选择器加载：先选择配对 PDF，再选择 `.labels.json`，统一在 **Fields** 查看，不再有独立 Label tab。可使用[标签样本](tests/fixtures/labels)；仅标签时显示两列，加载同一 PDF 的有效 Analyze JSON 后显示标签／提取值三列对照。**PDF + Labels** 已包含同一 invoice PDF 的真实分析结果，可直接查看完整对照。更换本地源文件会清除上一文档的标签和结果，避免误配；内置样例按钮仍加载项目内配对数据。

该页面由[演示宿主](frontend/demo)启动，直接使用[组件源码](frontend/src)。它用于开发和调试，实际 CLI 接入见[开发计划](docs/dev-plan.md)。

### 内置示例

五个入口都直接加载[项目样例资源](tests/fixtures)，开发服务与 `build:demo` 的行为一致，不依赖 Downloads、本机路径、环境变量或专用文件接口：

| 入口 | 源文件／配套结果 | 用途 |
| --- | --- | --- |
| PDF | `mixed-financial-docs.pdf`／`mixed-financial-docs.pdf.result.json` | 普通 PDF 示例。 |
| Receipt PNG | `receipt.png`／`receipt.png.result.json` | 票据图片示例。 |
| Large PDF | `large-bank-statement.pdf`／`large-bank-statement.pdf.result.json` | 当前 41 页的大文档分页、渲染和性能回归。 |
| PDF + Labels | `labels/invoice.pdf`／`labels/invoice.pdf.labels.json`／`labels/invoice.pdf.result.json` | 单页标注与同文档真实提取结果的三列对照、数组双表和匹配统计。 |
| Multi-page Invoice | `labels/invoice-multipage.pdf`／对应 `.labels.json`、`.result.json` | 12 页同一张发票、120 条跨页明细、独立真值和真实提取结果，覆盖首／中／末页定位与长数组。 |

默认打开普通 PDF，也可通过 `?sample=pdf`、`?sample=png`、`?sample=large`、`?sample=labels`、`?sample=multipage` 直接选择示例。切换与刷新只读取项目内已保存的数据，不调用 Azure、不上传文件。缺少声明的配套文件会在构建或加载时明确失败，不混用其他文档的结果。

真实分析结果统一使用 `<源文件完整文件名>.result.json`，保留 `.pdf`／`.png` 后缀；旧 `.cu.json` 是项目内部样本名，不是服务返回格式。既有结果的内容和 SHA-256 不变。invoice 配套结果由用户授权于 2026-11-13 调用一次真实服务获得，使用现有同字段结构 analyzer，原始响应未修改；再次打开 Demo 只读取保存结果，不重新分析。来源、授权及完整性哈希见[样例清单](tests/fixtures/manifest.json)。

Multi-page Invoice 是参照原 invoice 字段结构新制作的虚构测试文档，不是简单重复拼接单页发票。其 984 个标签值及来源坐标在分析前独立生成；2026-11-16 经用户授权，仅调用现有 `yslin_sample_invoice` 一次取得保存结果，未新建资源或修改模型。真实不匹配按原样展示，不根据返回值回填标签以制造全绿。需要重新制作 PDF／labels 时，可执行 `node scripts/generate-multipage-invoice.mjs <空目录>`；脚本不调用服务，并拒绝覆盖已有真实结果的配对目录，避免让旧结果与新 PDF 失配。

Large PDF 为任务所有者提供并授权纳入项目的测试配对数据，来源、权限说明、统计与完整性哈希见[样例清单](tests/fixtures/manifest.json)；不将其视为 Azure Samples 的 MIT 样例。内置样例随 Demo 构建，不打入通用 npm 组件或 CLI Release 的 Viewer 静态资源。

大型结果采用[后台解析与按需渲染](#implementation-limits)：大 Markdown 按 CU 分页标记浏览，单页大内容及复杂表格虚拟化展示，Result 逐层展开、分页展示长数组和长文本；不截断或改写原始数据，也不通过提高同步渲染阈值掩盖问题。切换 Markdown 分页不改变左侧 PDF，往返结果标签保留当前 Markdown 分页。

Markdown 不再显示底部渲染说明；多页内容使用底部固定的 44px 工具栏，居中放置与 PDF 相同样式的上一页箭头、页码输入／总页数及下一页箭头。输入页码后按 Enter 或离开输入框跳页，无效页码明确提示；正文独立滚动，首末页的 Markdown 箭头保持禁用，JSON 分页不变。

PDF 与 Markdown 的页码输入统一使用 0.5px 发丝底线，以内阴影绘制避免细边框被取整成 1px。默认无外框和底色，底线颜色与工具栏背景对比度至少为 3:1；悬停加深底线，鼠标和键盘聚焦均以蓝色底线及输入光标提示，不再显示额外矩形蓝框，其他控件的焦点轮廓不变。错误与禁用状态分别区分，输入框尺寸、底栏高度、居中及翻页行为不变。

### 本地标签与 Fields 对照

当前 Go azd 入口统一为 `azd ai cu analyze invoice.pdf --view`：沿用正常 Analyze 流程，自动检测 PDF 旁的 `invoice.pdf.labels.json`，将有效标签与本次完整分析结果对照，不读取相邻的已保存 `.result.json`，不再提供独立标签命令或别名。没有标签时正常查看分析结果；标签不可读或无效时，在终端和页面明确警告并继续显示分析结果。组件负责渲染和只读比对，Demo 直接加载项目样本，也支持手工选择配对文件；相邻文件发现仍由 CLI 宿主负责，浏览器组件不擅自读取本地文件。

标签按 `fieldLabels` 和相应 `value*` 解析。仅标签／结果未声明首个 content 的 `fields` 时，Fields 显示 `Field Name / Label Value`；有效 `fields: {}` 仍启用对照，标签值判为漏提取。仅标签参考模式仍用于 Demo 和组件输入，不表示恢复独立 CLI 命令。结果和标签均有效时显示 `Field Name / Label Value / Extracted Value`，按完整字段路径和类型值精确比较，保留大小写、空白、`0`、`false`、空字符串和 `null` 的区别。数组按原始下标配对；对象不因 JSON 属性顺序不同而误判。

Field Name 列的名称及其容器空白都可悬停预览默认来源，不包含拖拽手柄和展开按钮。两侧值列仍各自预览自己的来源，不自动翻页。

无 labels PDF 的 Fields 默认复用标签匹配绿 `#DCFBD7`：普通字段、对象摘要和数组值统一绿底，右侧值框、来源高亮与图例保持一致；缺失占位仍透明，低置信度只增加独立红框。绿色仅为默认展示色，不表示已匹配或人工确认，不增加标签列、双表或正确／错误统计。原有 Field／Value／可选 Confidence 列、单张数组表和保存布局保留。左侧 PDF 浮层的值为纯文字，不复用右侧底色；紫色标题和尖角、外框及 Confidence 徽标保留。默认绿底不应用于已有 labels 的会话（包括其他未绑定 content）、图片及非 Fields 详情。

标签 PDF Fields 保留 MUI 切换前的 cu-viewer 旧色值；无 labels PDF 仅在展示层覆盖默认绿底，不修改下列标签配色或比较状态。匹配／错误／漏提取三态仅在有标签且可比较时启用：

| 语义 | 旧版色值 |
| --- | --- |
| 未比较的普通／对象值 | `#ECF3FC` |
| 未比较的数组值 | `#DEE9FA` |
| 匹配 | `#DCFBD7` |
| 不匹配／误提取 | `#FFDADD` |
| 可比较时只有标签、没有提取值 | `#F8C0C8` |

部分子值不同的对象摘要和 Legend 中的对应色块共用柔和浅橙 `#FBE2C1`；子值保留各自的匹配颜色。

Fields 中，名称前和数组值旁的棱形星标统一为无描边的实心浅蓝 `#CBEAF1`；数组星标放在值色块左侧的空白处，不与同色值底重叠。字段名保持与普通字段相同的深色。该标记仍表示「原文无直接匹配，建议复核」。Viewer 先检查字段的来源片段，再检查同一 content 的 Markdown；`$610.00` 与 `610` 等价，不标记。没有可用原文时不判断，不用标签是否缺失或 Analyzer 的 `method` 推断。比较状态、低置信度红框和来源颜色不变。

无 labels PDF 的默认绿底不表示匹配或人工确认；有可比较标签时才表达匹配状态。低置信度仅为有实际值的提取字段增加旧红色 `#B43C4B`、60% 不透明度的独立红框（`#B43C4B99`），不改变填色。按用户确认完整恢复旧透明度，描边比先前的 80% 更淡，不再宣称其达到 3:1；文字可读性与紫色交互框的对比要求保留。`0`、`false`、空字符串和显式 `null` 仍是值；标签 confidence 不参与该规则。双方都无值的占位格保持透明，不计入正确／错误，不因返回 confidence 就画红框。漏提取来源使用标签自己的坐标和深红色，不伪造提取框；两侧各用自己的真实页尺寸。没有可比较结果时不把所有标签误判为漏提取，没有来源时不补造区域。

PDF Fields 的 Legend 共用“只读颜色说明＋独立显示开关”的布局和渲染逻辑。无标签模式把普通字段与数组的两个相同绿色示例合并为一个 `Field or array value`，保留 `123＋绿底＋红框` 低分示例，不显示匹配、错误或漏提取类别；字段和数组仍各有独立来源高亮开关。标签对照图例只保留匹配、不同或额外提取、部分子值不同和低置信度说明，不改变实际值和来源颜色。仅标签参考模式不显示提取置信度开关或示例；其他未绑定 content 继续使用各自适用的状态说明。图片及其他视图不变。字段／数组高亮开关只控制来源填充，低置信度开关独立控制红框：两个填充开关均关闭时，仍可单独显示低分来源红框，不显示填色。浮层分数徽标仍按真实分数显示低分提示，关闭描边不会改写分数或将其伪装成高置信度；阈值设置明确说明其控制独立红框。

数组双表默认并排显示，标签在左、提取在右；可用每组上方的 `Stacked`／`Side by side` 临时切换，刷新或更换输入后恢复默认并排，不写入用户配置。两种布局共用列宽和双向同步横向滚动；并排时额外同步纵向滚动以对齐同行，上下布局仍各自手动纵向滚动，其他数组组保持独立。长数组按可见行挂载；缺行／缺列明确占位。切换标签或折叠后在可滚动范围内恢复共享水平位置。搜索覆盖实际字段名、可读父子路径和两侧值，含 `/`、`~` 的名称可直接输入，无需知道内部 JSON Pointer 编码。底栏正确／错误按钮按叶子值（含数组单元格）计数，容器不重复；数量为当前内容全量统计。正确筛选只保留全正确数组，错误筛选保留至少有一个错误的完整双表。比较仅关联首个 content，切换其他 content 不自动套用标签。

没有保存布局时，三列对照默认采用约 45% Source／55% 结果的分栏，为双表留出更多空间；无标签和两列参考模式保留原默认比例。最小面板宽度和窄屏同步横滚不变，不删除或重排真实列。已有分栏、Confidence 和字段顺序偏好优先，不在打开或切换模式时改写；双击分隔条恢复当前模式的默认比例。

对照视图按参考图采用紧凑单行值标签，两张数组表共用列宽和分组边框。Fields 中缺失的标签值显示灰色斜体 `Not labelled`，缺失的提取值仍为灰色斜体 `Not returned`，对象摘要、数组单元格和占位同样按侧区分。缺失根据类型对应的值属性是否存在判定，不看展示文本；显式空字符串、`0`、`false`、`null` 及字面值 `Not labelled`／`Not returned`／`-`／`—` 均保留。匹配背景及 Confidence 的 N/A 不变。

点击任一侧值会定位并显示双值浮层：标签在上、提取在下，标题条和尖角固定为旧紫色。浮层的缺失文案同样区分标签与提取。只有实际返回的 **Extracted Value** 复用 Fields 的底色；标签值与缺失占位不铺背景，不给浮层正文加低置信度红框。普通单值浮层保留自适应宽度、12.5px 正文字号和间距，不套用双值对照布局。分数徽标仍在提取值旁；已返回的分数继续显示，低分徽标保留旧浅红 `#FFDADD`／文字 `#9B1C1C`，描边开关不改写或隐藏分数。两侧数组摘要也支持浮层，装饰范围只取各自实际后代来源的包围盒；没有来源时提示 `No source region`，不借用另一侧的位置。Legend 使用信息图标及“示例值＋匹配底色＋红框”说明低置信度，而不是把空心白框当成额外状态色。底栏保留字段位置、绿色正确数和浅红错误数；至少一处错误就把完整数组纳入错误筛选，实际计数来自输入数据，不复刻设计图的示例数字。

原始输入始终只读，不提供标签编辑。外部宿主可以传入 `source`、`labels`、可选 `result`，独立页面也支持显示宿主提供的可选 `warnings`；不要求宿主新增参数。已发布资源和已安装 CLI 不会因本仓库源码改变而自动更新。

Label 的常规悬浮／固定外框使用 1 CSS px 描边及约 1 CSS px 外边距；PDF Fields 的悬浮／固定轮廓恢复旧紫色 `#8063B5`／`#5B21B6`，与深红背景保持对比。低置信度红框在默认状态于全部来源填色之后独立绘制，避免像素对齐后的不透明填色覆盖红线；保持旧色值、60% 不透明度和 1.5 CSS px 线宽，不扩大命中区域。对应字段处于鼠标悬浮或固定选中时，暂时隐藏该字段、低分后代及与其来源完全重合或被真实来源片段完整包含的低置信度红框；离开悬浮或清除选择后恢复，键盘焦点预览、右侧低分标记和 Legend 不变。交互装饰框仍在自身来源外留出 3 CSS px。同一标签的紧邻词／标点及连续对齐多行可安全合框；同一比较字段的提取区域、与其完全重合的其他来源，以及完全落在标签真实片段内的来源不阻挡合框，显示框仍仅使用标签自己的真实片段。跨列、远距及含其他独立字段时仍保留独立框。原始来源、点击命中及 PDF 像素不变；图片和非 Fields 详情不应用这轮视觉统一。

## cu-cli 入口

以下是 Python cu-cli 已确认的命令契约；工作区历史接入分支 `feat/cu-result-viewer` 仍依赖已退出本仓库的 Python 宿主。本次没有修改相邻 toolkit，也没有替它完成原生下载/缓存/托管迁移，不能将旧接入或公开 CLI 视为已兼容新的 Release 交付：

```powershell name="cu-cli 查看结果"
cu analyze sample.pdf --view
cu analyze sample.pdf --view --result sample.result.json
```

第一种按原有流程分析，完成后打开 Viewer；第二种只读取已有源文件和 JSON，跳过分析、登录和服务调用。不带 `--view` 时保持现有 CLI 行为，不自动打开。首版每次查看一份本地 PDF/图片，服务前台运行至 Ctrl+C；关闭标签页不会结束服务。资源分发和限制见 [CLI 交接契约](docs/dev-plan.md#cli-handoff)。

### 原生宿主与资源更新

当前 Go azd 分支从 `cu-viewer-static` 内嵌完整生产页面，不在运行时下载或缓存 Viewer，也没有 `viewer update` 命令、每日版本检查或 Node.js/Python 运行依赖。更新本仓库后，需要完整同步生产资源、重新构建并安装配套扩展；旧安装不会自动获得新页面。静态资源缺失在分析或浏览器启动前明确失败，不打开空白页、不重复分析。

每次修改 Viewer 后，用已核验的新版安装包直接更新本机默认 `azd ai cu-pr`，再用该命令验收。隔离安装不替代这一步；正式版 `azd ai cu` 和现有 Azure 默认配置保持不变。

Go 的 `analyze --view` 沿用正常的分析和认证流程，Viewer 查看阶段不额外调用 Azure，也不改写 PDF、标签或结果。服务保持前台运行至 Ctrl+C；宿主诊断写入 stderr，不污染原始结果输出。

`azd ai cu-pr analyze first.pdf second.pdf --view --output json` 可在同一 Viewer 查看本次批次的多份本地文件。左侧 **Files** 使用可折叠的紧凑列表：按扩展名显示文件类型图标，与 ZIP 的 **contents** 文件树使用同一套配色，未知格式使用通用图标；不同名的文件各占一行，仅同名文件显示目录。文件名使用常规字重，选中时仍有背景高亮。**Reused** 表示沿用已有结果、本次未重新分析。顶部可按文件名或目录搜索并查看命中数。搜索不切换正在看的文件，清空后恢复原顺序。切换只加载对应原件和结果，不触发分析；点开不可用项可看原因，不影响其他结果。单文件仍保留原布局；`view` 带单个文件时仍默认复用有效的已保存结果。

**Files** 展开或收起时都隐藏滚动条，仍可用滚轮或触控板滚动。下方还有文件时，点 **Theme** 上方的向下翻页按钮可翻近一屏，不改变当前文件。展开时按钮与文件行同宽；收起时保持窄按钮。收起后仍可点击文件图标切换，悬停显示完整文件名，同名文件还显示目录；主题图标可直接打开 **Theme** 选项。重新展开时会恢复原来的搜索条件。

**Files** 底栏与原文工具栏保持同高（44px）、同底色，展开或收起时均对齐。空白页的 **Files** 标题、添加按钮和引导卡使用 14px Segoe UI；主要操作按钮复用 **Fields** 选中行的主题紫色。

从交互式终端运行多文件 `analyze --view` 时，如果没传 `--analyzer` 或 `--no-prompt`，Viewer 会先打开。选中待分析的 PDF 或支持的图片时，Viewer 先在本机显示原件，再显示 **Analyzer** 选择；不支持预览或预览加载失败时仍可手选。点 **Analyze file** 才提交这一份。新文件不会沿用上一份的分析器，切换文件不会发起分析。已提交或已有可复用结果的文件不会重复提交。

不带文件运行 `azd ai cu-pr view` 或 `azd ai cu-pr analyze --view` 可打开空白 Viewer。用 **Add files** 或拖放添加本地文件，文件只会暂存在本机，支持的原件同样会先显示预览。Viewer 不读取文件内容来推荐分析器，也不为推荐单独提交 OCR。为当前文件选择 **Analyzer**（或用 `--analyzer` 固定），点 **Analyze file** 才提交。完成后点 **Download JSON** 保存 `<文件名>.result.json`；退出会清理暂存文件，不修改原件。

首次分析明确失败时，文件标为 **Failed** 并保留分析器卡片。可以更换分析器或保留原选项，再主动点 **Retry analysis**；不用重新添加文件，重试可能计费。若显示 **Status unknown**，Viewer 不会重新提交；有原操作可查时，**Check analysis status** 只续查该操作。暂存文件变化或结果无法读取时仍显示 **Unavailable**。

与本机 CLI 的会话断开时，Viewer 只在主区域顶部提示从 CLI 重新打开。左侧 **Files** 保留文件状态，单个文件的分析错误仍显示在对应卡片里。

展开 **Analyzer** 或 **New analyzer** 后，可以按分析器 ID 搜索（不区分大小写）。取消勾选 **Include custom analyzers** 可只显示预置分析器；筛选在本次 Viewer 会话中共用，不改变已选项。用鼠标点击或方向键和 Enter 选中，按 Esc 关闭。搜索、筛选和选中都不会提交分析。

待分析文件和 **Change analyzer** 中可选择 **API version**。切换时载入该版本的分析器，当前选择不再可用时需重新选择。默认沿用 CLI 解析出的版本；显式传入 `--api-version` 时锁定。提交后本次操作使用的版本不会随选择改变，续查仍使用原操作。**Files** 的 **Show API version** 默认关闭；打开后显示每份结果记录的实际版本，没有记录时显示 `—`。

选错分析器时，点 **Files** 已完成文件右侧的 **⋯**，或右键点击文件（键盘用 `Shift+F10`），选择 **Change analyzer…**。选不同的分析器后点 **Reanalyze file** 才会提交，可能产生费用。只有成功才替换原结果；失败时仍可查看和下载原结果。收起 **Files** 后仍可用右键菜单；显式传入 `--analyzer` 时不提供此入口。

安装新版 `cu-pr` 后，从本仓库根目录运行下面的命令，可在左栏一起打开十份验收样例：普通 PDF、PNG 票据、长 PDF、单页和多页标签对照、两种 ZIP、跨页报告、DOCX 和 HEIC。ZIP 在左栏各占一项，通过 **contents** 切换包内文件。DOCX 验证无法预览原件时的 Markdown 显示。`synthetic-heic.heic` 使用合成坐标，仅验证解码和定位，不是服务分析结果。其他样例回放原始保存结果；脚本不登录、不提交分析，按 `Ctrl+C` 结束。正常使用 Viewer 不会自动加载测试样例。

```powershell name="离线验收 cu-pr Viewer"
pwsh -NoProfile -File .\scripts\open-cu-pr-samples.ps1
```

能否分析由所选分析器和 API 版本决定，参见 [CU 支持的格式和限制](https://learn.microsoft.com/azure/ai-services/content-understanding/service-limits)。PDF 和支持的图片照常预览；其他可分析文件仍打开完整结果。对于 ZIP，`contents` 按完整路径预览外层 PDF／支持的图片，以及一层嵌套 ZIP 里的 PDF。目录路径可以保留，不打开更深层 ZIP，也不向磁盘解压；没有可用预览的条目仍可查看结果。分析失败仍正常报错。

当前条目没有原件预览时，Viewer 在左侧顶部用深灰底、橙色文字显示 `Source preview unavailable. Showing Markdown.`，明确下方是分析结果的 Markdown，而非原件。未返回非空 Markdown 时，横幅只提示原件无法预览，下方显示 `No Markdown returned`。此时不显示原件工具栏，右侧不重复提供 **Markdown** 标签，**Info**、**Result** 等适用标签仍可用。

业务验收使用 [business-documents.zip](tests/fixtures/business-documents/business-documents.zip)：外层是一页发票与含 66 笔流水的三页对账单，内层是一份两页业务报告。用 `azd ai cu-pr analyze .\tests\fixtures\business-documents\business-documents.zip --view` 分析后，可在 `contents` 里选择这些 PDF 预览。样本业务数据均为虚构，详细路径和哈希见[样本清单](tests/fixtures/manifest.json)；[原始 Demo ZIP](tests/fixtures/embedded-simple-pdf-nested.zip)包含可预览的两页和三页内层 PDF，用于快速回归。可从 [HTML 模板](tests/fixtures/business-documents) 重新导出 PDF：`node .\scripts\generate-business-documents.mjs (Join-Path $env:TEMP 'cu-business-pdfs')`。导出会检查页面和文字，不覆盖已有 PDF；重建 ZIP 后需重新分析，不能复用旧结果。

新功能使用 `2027-01-01` 的真实响应开发和验证。使用已同步 Viewer 的 `azd ai cu-pr` 私测扩展，通过 `config set` 保存该版本和支持它的开发端点；私测配置不覆盖 `azd ai cu` 的用户默认值。以合成 PDF 运行 `azd ai cu-pr analyze .\sample.pdf --view --output json --output-file .\sample.pdf.result.json`，在 **Info** 确认响应版本后，可将保存的 PDF／JSON 用于离线回放。已有版本的样本继续用于兼容性回归。

其他语言宿主可各自实现 Release 下载／验证／缓存与只读本地托管，不依赖本仓库的 Python 包。历史资源预览 [v0.1.0-preview.1](https://github.com/changjian-wang/cu-viewer/releases/tag/v0.1.0-preview.1) 仍保留，但不代表当前 Go 分支正在使用它，也不代表 Python/C# 等宿主已经接入。旧 `python -m cu_viewer`、独立 `cu-viewer` 命令和 Python API 已移除。

<a id="embedding"></a>
## 嵌入 React

包目前为私有候选，未发布到 npm。先构建并生成本地 tgz，再由宿主安装该产物及其自己的 React/React DOM：

这是 TypeScript 版 cu-cli 等组件宿主的保留交付方式，不要求其他语言通过 npm 或 Python wheel 获取前端资源。

```powershell name="生成私有安装包"
npm run build
npm pack --ignore-scripts
```

已验证 React 18/19 的独立安装包宿主；具体版本和范围见[开发计划](docs/dev-plan.md#verification)。

```tsx name="宿主中的 Viewer"
import { ContentUnderstandingResultViewer } from "cu-viewer";
import type { ContentUnderstandingResultViewerProps } from "cu-viewer";
import "cu-viewer/styles.css";

export function AnalyzeResultView(props: ContentUnderstandingResultViewerProps) {
    return <div style={{ height: 720 }}>
        <ContentUnderstandingResultViewer source={props.source} result={props.result} />
    </div>;
}
```

`source` 必需；`result` 与 `labels` 至少提供其一。既有 `source` + `result` 调用保持兼容：

| 输入 | 当前行为 |
| --- | --- |
| `source` | `File \| Blob \| ArrayBuffer \| string`；从内容识别 PDF/JPEG/PNG/BMP/HEIF/HEIC，不只相信扩展名或 MIME。 |
| `result?` | `unknown`，传入已解析的原始 CU JSON 对象；接受 Succeeded envelope 或 inner result，不要求宿主标准化或构造 SDK 模型。 |
| `labels?` | `unknown`，传入已解析的本地 `.labels.json`，根级需要 `fieldLabels` 对象。当前标签来源仅支持 PDF；单独提供时默认进入 Fields 两列参考模式，与首个 content 的有效字段同时提供时自动对照，不伪造 Analyze 结果。 |

可选字段顺序配置：

| 输入 | 行为 |
| --- | --- |
| `defaultFieldOrder?: ViewerFieldOrder` | 非受控初始顺序；同结构的合法浏览器偏好优先，否则采用此值，再采用原始输入顺序。 |
| `fieldOrder?: ViewerFieldOrder` | 宿主控制顺序；组件只呈现该值，不把宿主顺序另存为浏览器顺序。没有变更回调时只读。 |
| `onFieldOrderChange?: (order: ViewerFieldOrder) => void` | 提交新的不可变顺序映射；受控模式由宿主更新 prop 并负责持久化。 |

`ViewerFieldOrder` 为 `Readonly<Record<string, readonly string[]>>`：以内容相对的、正确转义的 JSON Pointer 表示字段路径，根层使用 `$root`。例如 `{ $root: ["/InvoiceId", "/Customer"], "/Customer": ["/Customer/Name"] }`，不含 envelope、content 序号或 `valueObject` 容器路径。未列出的同级字段仍按输入顺序追加；数组业务行与单元格不可重排。排序、搜索及表格投影均不改写原始 JSON。

上述排序输入也适用于标签参考和标签对照模式；对照时标签值与提取值整行一起移动，不打散对应关系。

拖拽字段靠近 Fields 列表顶部／底部时会持续自动滚动，停留边缘无需继续移动鼠标；只滚动字段列表，不移动 PDF。离开边缘、移出列表、放下、取消、失焦或切换输入后停止，卸载时清理动画。无标签、仅标签和对照模式复用同一逻辑；原有同级排序、数组限制及只读／筛选／关联范围限制不变，只有合法放置才保存顺序。

```tsx name="受控字段顺序"
import { useState } from "react";
import { ContentUnderstandingResultViewer } from "cu-viewer";
import type { ContentUnderstandingResultViewerProps, ViewerFieldOrder } from "cu-viewer";

export function OrderedResultView({ source, result }: ContentUnderstandingResultViewerProps) {
    const [order, setOrder] = useState<ViewerFieldOrder>({ $root: ["/InvoiceId", "/Customer"] });
    return <div style={{ height: 720 }}>
        <ContentUnderstandingResultViewer source={source} result={result}
            fieldOrder={order} onFieldOrderChange={setOrder} />
    </div>;
}
```

提供有界宿主高度并加载包内 CSS。桌面双栏保留源区 570px、结果区 440px 与 8px 分隔条的最小宽度；更窄的嵌入容器在组件内水平滚动，不自动上下堆叠。字段与内嵌数组表格各自滚动，不把表格横向溢出传到结果外层。

<a id="azd-viewer-preferences"></a>
### azd Viewer 字段顺序

生产入口通过 `session.json` 中可选的 `fieldOrderUrl` 读取宿主偏好，并复用受控 `fieldOrder`／`onFieldOrderChange`，不把宿主顺序另存到浏览器。没有该能力的旧宿主及普通 React 嵌入仍保留既有浏览器偏好。

带提取结果的标签对照也使用同一宿主持久化链路。恢复顺序使用当前内容实际显示的字段树；合法的大标签文件完成分时校验后照常恢复排序。当前内容暂时没有的仅标签字段或对象子级顺序，不会被其他内容中的拖动覆盖。仅标签生产会话不声明 analyzer 排序接口，仍使用浏览器偏好；普通嵌入的仅标签和对照模式都可在相同字段结构重新打开后恢复根级及对象内排序。Reset Field Order 只重置排序。

Go CU 宿主把用户实际自定义的顺序保存到 `azd config` 使用的用户 JSON，层级为 `extension → installed → ["azure.ai.content-understanding"] → Viewer → fieldOrderByAnalyzer`。键仅使用完整 analyzerId，例如 `prebuilt-invoice`；排序配置不保存 endpoint、文件名、路径或 API 版本。同 analyzerId 跨资源、换文件或重启后复用，不同 analyzerId 互不影响。值沿用 `ViewerFieldOrder` 的内容相对 JSON Pointer 映射，而不是只保存顶层名称数组。

旧 `endpoint#analyzerId` 键在首次读取或保存偏好时迁移为纯 analyzerId，保留已有顺序、其他设置和安装元数据；相同顺序可合并，同名 analyzer 的不同旧顺序会明确报错、不覆盖任何一份，需先选择保留的顺序。迁移只处理已有自定义，不创建默认排序。连接服务所需的既有 CU endpoint 设置不受影响。

只打开文件、展开对象或修改置信度显示不会创建排序覆盖；Reset Field Order 只移除当前 analyzer 的覆盖，保留其他 analyzer、扩展安装元数据、`Viewer` 中其他设置及既有 CU 默认值。失效字段／父级路径只在展示时忽略，新字段按原顺序追加，不因 schema 兼容处理改写顺序。读取失败时仍可查看源文件和结果，但排序禁用并明确提示；写入按顺序提交，失败明确提示并回到最后确认的顺序。

该桥接要求配套的 Viewer 和 CU 宿主；扩展重装／更新时保留 `Viewer` 还要求包含安装记录保留修补的 azd 核心。旧 azd 可能在修改安装记录时丢弃该字段，本轮没有替换系统 azd 或已安装的私有扩展。

### 查阅、来源与偏好

- 左下角的 **Theme** 图标打开小菜单，可选 **Follow system**、**Light**、**Dark**，当前项用勾标记，悬停图标会显示当前设置。有 **Files** 时在列表底部，单文件在原文区底部，包括仅标签和无原文预览的情况。默认跟随系统，手动选择在下次打开时恢复。深色主题降低字段底色的亮度，保留状态区分，并与图例和字段预览一致。选中的字段名左侧有浅紫标记，和悬停区分，不改变字段底色。PDF、图片和缩略图保持原色。`cu-pr` 将主题记在 azd 用户偏好中，独立嵌入使用浏览器偏好。
- Markdown 底栏的 **Markdown settings → Show line breaks** 默认关闭，软换行继续显示为空格。开启后只在段落、列表项和引用里的软换行显示淡色 `↵` 并另起一行；硬换行、段落边界、代码、原始 HTML 和表格不变。复制预览时，纯文本和富文本均保留软换行，不带新增标记；富文本保留加粗、链接等格式。原始 Markdown、Result JSON、搜索及跨度定位不变。azd 宿主把设置作为用户偏好保存，跨分析器、会话和扩展重装复用；独立嵌入和未提供该能力的旧宿主使用浏览器偏好。
- 在 Markdown 上悬停时，关闭 **Show line breaks** 按段落联动原文，开启时按逻辑行联动；窗口自动折行不另分一行。选区优先于悬停，选中部分词或跨行、跨来源页时，高亮所有与选区相交的 OCR 词。悬停和选择不移动原文。有有效原文坐标时，文字旁或当前单元格的留白会提供相同的准星按钮 **Locate in source and pin highlight**，提示会注明原文已在视野内或显示目标页码。点击后固定两侧高亮并替换上一次固定：原文已可见时不移动；否则优先留在有匹配的当前源页，必要时滚动或跳到首个匹配页。缩放不变。准星不挡选字；准星出现时，从 Markdown 内容区按 Tab 会先聚焦准星，Enter 或空格可定位，不激活则可继续 Tab 到正文中的链接和折叠块。手动翻页保留固定高亮；**Continues on page N** 可定位后续页，Markdown 底栏的 **Clear location** 或 Escape 清除且不返回。匹配用当前 content 的原始 Markdown 偏移和 `stringEncoding`，缺少词范围或几何时不显示按钮。
- 打开 **Markdown** 标签时，悬停左侧文档预览会同时标出原文区域并高亮右侧文字。关闭 **Show line breaks** 时两侧按段落，开启时按原文 OCR 行；深色主题沿用紫色系，只增强悬停底色和边框的对比度。当前 Markdown 页的命中不在视野内时，只在右侧滚动到最近的可见位置；已可见时不动。移开清除两侧临时高亮，保留右侧滚动位置；左侧不动，不自动翻页、切换标签、展开折叠内容或固定定位。已有的 Markdown 选区优先；缺少有效坐标或偏移时不猜测命中。
- Markdown 正文和表格单元格中的单行 `$...$` 行内 LaTeX 在本地 Worker 中渲染为 MathML，无需联网加载字体或脚本。普通美元金额、转义的美元符号和代码保持原样；无法解析的公式保留字面文本。可搜索公式中显示的文字并定位原文。复制选区时保留整条公式：纯文本使用单行 `$...$`，富文本保留完整 MathML 和上下标。原始 Markdown 和 Result JSON 不改写。
- **Search Markdown** 搜索当前内容所有 Markdown 页的渲染文字（含折叠内容），不区分大小写，不匹配格式标记或 `↵`。输入后定位第一处；搜索框内 Enter／Shift+Enter 循环到下一处／上一处，也可以输入匹配序号后按 Enter。只展开挡住当前匹配的折叠区，匹配已可见的折叠标题时不展开。软换行按空格匹配，不受 **Show line breaks** 影响。当前匹配有原文坐标时，左侧保持缩放并优先在当前页定位；手动翻页后，直到换到另一处搜索匹配才再次自动跟随。无坐标时只在 Markdown 内定位。清空搜索移除两侧搜索高亮，不清除已固定的定位。
- Fields 默认显示 Field／Value 两列；右侧 Settings 中的 `Show Confidence` 使用左侧标签、右侧紧凑滑动开关，复用 Legend 的轨道和焦点样式，保留 35×28px 点击区域。文字、同一 label 行内空白和开关均可原生切换第三列，点击时不关闭面板，键盘 Space、外部点击及 Escape 行为保留。沿用原有 `columns` 浏览器偏好，已保存的三列设置继续有效。置信度阈值为 `0.70`，三个高亮开关默认启用；未知置信度与有效的 `0` 区分，组级 Confidence 仍留空。
- 右侧 Fields 移除顶部统计／搜索／筛选区域，只保留结果标签和表格。标签栏与 Fields 表格从两栏分隔条右侧开始，不另留一条空白；字段层级缩进和分隔条的拖拽区域不变。44px 底栏与 Source 对齐：左侧为搜索，placeholder `Search field names or values...` 明确字段名／值搜索范围，悬停保留完整提示；“上一字段 — 当前序号／总数 — 下一字段”（例如 `1 / 73 fields`）整组相对整个底栏居中，不随左右控件宽度偏移，数字只读；Settings 齿轮和对照模式的匹配／错误计数靠右。最窄支持宽度为 440px，各项不重叠。浏览器管理字段配置时，Settings 的 `Use Customized Field Order` 位于 `Reset Field Order` 正上方；有 Confidence 的视图中排在 `Show Confidence` 下方。不再显示 Low confidence 筛选及阈值／浏览器偏好说明。
- Settings 的 Reset Field Order、Collapse all object fields、Expand all object values 均使用全宽左对齐操作行，启用时悬停／键盘焦点使用与值菜单一致的浅蓝高亮；禁用操作不显示可点击高亮，原禁用原因及回调保持。
- 当前序号按当前可见、可导航的字段及对象／数组分组从 1 连续编号，折叠分组本身是目标，不进入隐藏子字段；展开后才浏览可见子字段／真实数组单元格。搜索／关联范围包含必要的可见祖先，不把暗淡的非匹配上下文单元格加入导航；无匹配时为 `— / 0 fields` 并禁用前后按钮。手动折叠已选子字段的祖先后，保持实际选中身份，以可见折叠祖先的位置继续导航。拖拽、键盘重排、受控宿主顺序更新及 Reset Field Order 实时重算序号，不保存独立游标、不改原始 JSON。数组按原业务行、统一显示列从左到右导航，不编号未显示为字段行的业务行对象，不虚构缺失单元格；首尾继续循环，未选中时 Next 从首字段、Previous 从末字段开始。
- 无标签、仅标签和对照 Fields 的 `↑`／`↓` 与底栏上一／下一字段共用可见顺序，只改变选择和焦点，不改变对象／数组展开状态。点击已选分组的展开／折叠箭头后可直接继续按 `↑`／`↓`，无需再点字段名。优先聚焦对应值单元格；展开分组没有可聚焦摘要时回退到名称。对照时优先聚焦已有提取值，否则聚焦相应标签值或缺失占位。搜索只临时展开匹配路径，清除后恢复手动状态；显式原文定位隐藏字段仍可展开祖先。`Alt+↑`／`Alt+↓` 仍用于同级排序。
- 三种 Fields 模式均支持点击字段行空白（包括名称与值之间、列边界和值文字外侧）选中并聚焦该行，可接着按 `↑`／`↓`。包含对象／数组分组及缺失值，点击空白不展开对象或打开完整值。对照的行选择沿用字段默认来源，只有点击标签／提取值按钮才指定各自来源；展开箭头、拖拽柄和值菜单保留独立动作。内嵌数组仍按单元格选择，不把多值业务行自动当作单个字段。
- 来源的多页文档箭头与字段导航一样首尾循环：第 1 页的 Previous 跳到末页，末页的 Next 回到第 1 页，边界 tooltip 分别为 `Previous page (last page)`／`Next page (first page)`；其他页为 `Previous page`／`Next page`。单页 PDF 的箭头仍禁用并提示 `Single-page document`，来源未就绪时提示 `Source not ready`；图片仍显示单页说明。页码输入继续严格校验 `1–总页数`，不把 `0` 或越界输入自动循环，也不改变既有定位、缩放及其他快捷键行为。右侧保持 `Previous field`／`Next field` 与字段循环，无匹配时禁用并提示 `No matching fields`。悬停不导航，工具栏尺寸及原有无障碍名称不变。
- `Hide missing`、`2 columns`／`3 columns` 和低置信度筛选按钮移除，对应隐藏／分数筛选状态不再保留；缺失字段仍参与搜索／导航。移除 `not returned` 统计不删除缺失值或原始 Result；没有返回置信度的值仍按实际情况显示 N/A，不当成分数 0。搜索及关联表格范围仍可暂时过滤行，清除搜索／退出范围会恢复全部字段；左侧 Legend 的低置信度高亮开关和真实阈值语义不变。
- 表格关联范围保留 Show all、范围说明和被搜索隐藏字段的提示；实际错误／重排提示不被删除。Reset Field Order 只恢复字段顺序，不重置 Confidence 显示、阈值或其他设置。字段完整值详情和复制反馈放在内容区、底栏上方，不把右侧底栏顶离左侧。右侧设置向上展开，Esc／关闭返回齿轮，外部输入不抢焦点。其他结果标签不提供 Fields 专属控制。
- 演示页面最底部的 Local source／HEIF/HEIC 说明条移除，不保留空白占位；左右工具栏位于页面底部，源文档和结果使用原说明条释放的 26px 空间。演示样本、本地文件选择、只读行为、资源格式支持及安全策略不变。
- 没有已保存偏好时对象默认折叠，非空数组表格默认展开，包含折叠对象内暂时隐藏的表格；打开父对象后表格仍保持展开。Fields Settings 的 `Collapse all object fields`／`Expand all object values` 覆盖嵌套对象，不改变表格的手动状态或字段顺序。搜索期间临时展开匹配路径，批量对象操作禁用并提示先清除搜索。
- Demo／普通 React Viewer 在同一字段结构的浏览器偏好中，将对象的手动展开／折叠（含批量）保存为 `objectExpansion`，与 `order` 同记录、各自独立；自定义开关开启时刷新或重新打开同结构会恢复。数组及其业务行、搜索、原文定位和临时关联范围不保存展开状态。azd 宿主的配置及展开行为不变。
- `Use Customized Field Order` 默认开启，旧偏好无需迁移。关闭立即采用原始 JSON 顺序和对象默认折叠，不删除已保存配置；此时禁用重排和 `Reset Field Order`，对象仍可临时开合但不保存。再次开启恢复已存顺序和对象状态，不改变本次会话的数组开合。开关状态随结构保存；`Reset Field Order` 只清除顺序，不改开关和对象配置。表格关联范围内禁用开关，azd 及宿主受控排序不显示该开关。
- 低置信度仅表示优先查阅；右侧只强调低置信度值，不染整行。原始 PDF／图片文字不重画；来源采用完整色强的 multiply 混合高亮及独立的固定／临时预览轮廓，不额外以 75% 透明度冲淡色板，也不以实色遮盖原文。不再常驻黄色 OCR 底层，原始 OCR 数据仍保留在 Result。
- 来源高亮有独立的 1 CSS px 同色圆角外沿，仅改善视觉留白；装饰层不参与交互，不扩大真实来源坐标、点击命中或浮层锚点。关闭对应源区高亮时，外沿也一并隐藏。
- Show field highlights／Show table highlights 只控制源区填充；右侧字段及内嵌数组的低置信度提示仅由 Show low confidence highlight 控制。三个开关与颜色说明合为同一 Legend 列表，不再保留独立 Options 区域；齿轮设置只保留 `0–1` 数字阈值与 `0.01` 步进，保留输入的实际阈值精度及三个开关的原有含义。
- Source 仅保留来源视口下方的一条 44px 工具栏：左侧只显示文件图标和文件名，不再显示字段名、状态提示、计数、多来源前后切换或分组来源页选择器；页码相对整个 Source 居中，缩放／适应／旋转及 Legend／设置靠右。原 57px 顶部栏移除，文档阅读高度增加 57px。长文件名仍单行尾部省略，完整名称及 PDF 页数／图片尺寸保留于悬停／无障碍描述。最窄支持宽度为 570px；900px 及以下使用紧凑控件，选择变化不增减行高，fit 按真实可用空间重算。右侧字段定位、居中页码导航和原文来源点击保留，真实来源错误仍独立明确提示。
- 左右设置弹层的可见标题统一为 `Settings`；齿轮悬停提示和弹层无障碍名称分别为 `Source settings`／`Fields settings`，关闭按钮也按所在面板区分。左侧保留 `Confidence threshold`，右侧保留 `Show Confidence` 和 Reset Field Order，不改变阈值、高亮、排序或偏好行为。
- 仅当当前内容有 **Fields** 标签时显示 **Legend**，切到其他标签不会隐藏它。`prebuilt-layout` 等没有 Fields 的结果不显示 Legend。可用时在所有宽度下保留文字按钮，不再常驻简版色块。PDF Fields 使用上述共用的颜色说明／独立开关布局；图片及其他视图保留字段／表格的正常和低置信度四种只读色板，以及原有三个开关排列。`Confidence unavailable` 图例说明已移除，但灰色无分数来源的渲染语义不变。色块和文字都不可点击或聚焦。
- Legend 三个开关的视觉尺寸缩小 20%：轨道为 28×16.8px、滑块为 12px，居中保留原有 35×28px 点击区域。轨道外的热区仍可切换，Tab／Space 和清晰的焦点提示保留；颜色、状态含义及高亮／偏好逻辑不变。
- 原 34px 提示行及常驻手势说明已移除，不留空行。按后续明确确认移除底部 X，不新增替代按钮；清除沿用已有 Esc／原文空白处点击，保持原操作逻辑。演示宿主的 Source／Result 文件选择区及右侧结果工具栏不属于此次 Source 工具栏合并范围。
- PDF／图片首次打开或更换文档、尚无可显示画面时显示 Loading source。同一文档翻页、缩放、旋转期间保留已绘制画面，新光栅离屏完成后直接替换，不清空画面或显示整块 Loading 占位。翻页／旋转等待期间保留旧帧尺寸及实际页码；来源框、命中交互和定位仍等待目标帧及其几何就绪，不能把旧画面当作新页使用。真实失败仍明确提示。
- 固定百分比缩放后，页面四边都保留在实际可滚动范围内，滚动／拖动后仍可访问完整原文；不会为消除裁切而自动切回 Fit page 或改变所选比例、页码及关联字段范围。手势锚点、来源坐标和浮层定位与实际页面位置保持一致。
- 所有支持的 Source 宽度均直接显示底部旋转按钮，不再通过 More 回退；顶部 More 和独立的 Reset layout widths 菜单入口已移除。分栏仍可拖动，双击来源／结果分隔条或字段列分隔条可分别恢复默认宽度；右侧字段及值操作菜单不受影响。
- 字段／表格开关控制各自的全部来源填色，包括低置信度和无置信度来源，不删除来源命中或选择轮廓。低置信度开关关闭时，低分值按正常字段／表格色显示，右侧低置信度强调关闭；N/A 仍表示未返回分数，不等于真实 `0` 或值未返回。三个开关始终可操作，全部关闭后也能恢复。
- 完整图例和设置均向上展开，按真实来源视口高度限高并内部滚动，不遮住底栏控件。Legend 名义宽度为 310px、最大高度为 520px；Tab 只访问关闭按钮和三个开关，颜色说明不进入 Tab 顺序。页码校验错误显示在底栏上方，不撑高单行工具栏；阈值错误仍在设置面板内明确提示。Legend／设置互斥；Esc 或关闭按钮返回对应入口焦点，外部点击或图例键盘移出不抢焦点。仅打开或点击只读色块不保存偏好。
- 偏好键和外层 v1 格式不变，阈值、三个开关、布局和字段顺序继续保存。旧记录中的合法 `sourceCategories` 五类隐藏状态只做兼容校验，不再影响渲染，也不在读取时重写存储；下次用户修改设置后不再写入该废弃字段。畸形旧记录仍明确报错并等待显式重置，不自动覆盖。
- 实际鼠标移动或明确键盘聚焦才预览，预览不翻页、不滚动。点击、Enter 或定位菜单才选择并按需跳页；分组定位包含全部真实后代来源，不以第一个子字段代替整组。
- 普通字段、嵌套值、数组单元格及 Paragraphs 段落选中后，左侧保留该目标在当前页的全部真实来源。相邻、同列的多行值可用一个无填充、无额外留白的显示外框表达；Fields 中被当前真实片段完整包含的其他来源不阻挡合框，标签侧也忽略与配对提取片段完全重合的其他来源。跨栏、分散或外框会圈入其他目标的独立区域时仍保留多个原轮廓。Fields 检查包含已隐藏的缺失字段，不按名称做特例，也不把不同目标或整组选中强行合框。
- 合框只改变选中装饰层；原始来源多边形、逐片段置信度底色、点击命中及定位仍独立保留，新增空白不成为可点击来源。真实片段索引不是显示框索引，选择原文中的另一片段不会缩小选中范围；跨页仍需显式操作，不再在底部展示来源数量或 `Location n of total`。
- 普通字段／数组值及 Paragraphs 段落的鼠标与明确键盘焦点预览使用同样的完整、1.8px 中性实线外框及安全合框规则，不再只虚线框住当前一行。预览与固定状态仍独立：悬停不替换固定项、不改定位序号、不翻页、不滚动或增加留白；离开后只清除临时框。数组分组、Figures、Signatures 等其他详情预览保持既有样式。
- PDF Fields 的普通值鼠标预览采用局部视觉去重：某个固定框对应的全部真实来源被同一预览外框完整覆盖时，临时隐藏该固定描边，离开后原样恢复；不取消选择，不改变右侧选中状态、来源填色或命中。部分交叉、未完整覆盖的多行框及其他位置的选中框保留。有无标签、标签值及提取值遵循同一规则；同字段／已选分组后代的既有选中优先规则、键盘焦点预览、图片及其他视图不变。
- Fields 中的对象字段也支持悬停／焦点浮层，包括折叠及嵌套对象。正文复用右侧对象摘要，例如 AmountDue 的 `610 USD`，表格关联范围内只摘要范围内值，不生成组级 Confidence。对象预览取当前页全部实际后代来源的包围盒并集，使用无填充、无留白的 1.8px 显示框；真实来源及点击命中不扩大。没有当前页来源时不造框、不翻页，空间不足时沿用只显示轮廓的规则；悬停不展开对象、不改变固定选择、字段顺序或文档视口。
- 点击 PDF 中的段落后，右侧选中对应的真实段落，必要时只在段落列表内将其安全显示并使用与 Fields 一致的来源定位强调，不抢走 PDF 焦点。重复点击可重新定位；仅悬停、右侧选择和标签恢复不重放或覆盖手动滚动。Esc／原文空白处点击沿用 Fields 的清除规则，不修改原 PDF、原始段落内容或 JSON。
- 生产页面删除独立的 54px 应用标题栏，保留结果标签和底部文件名／翻页／缩放工具栏。浮层优先放在当前连续来源块下方，下方不够时改放上方，左侧对齐且间距 12px。两侧都放不下时隐藏，不自动滚动或改变真实来源坐标。鼠标离开实际命中区立即关闭，不保留 150ms 延迟；浮层鼠标穿透，不能阻挡背后的其他字段。点击只固定选择，离开后不回退显示已选字段的浮层；键盘焦点预览及 Escape 保留，显式定位仍只按需显示真实来源。
- 普通 Fields 浮层名称和正文与正常结果值共用 12.5px 字号；名称使用常规字重 400，正文保留半粗 600，置信度徽标仍为 11px。PDF 浮层的名称区及尖角保留旧紫色。无 labels 时值不铺底色；PDF + Labels 的对照浮层仍只有提取值复用对应的 Fields 底色，不加低置信度描边。长名称换行，紧凑正文可裁剪但完整值仍在结果／详情中滚动和复制；该持久入口是不可悬停浮层的等效阅读方式。段落仍只显示真实 Content，不添加虚构字段名或 Confidence。
- 键盘在字段上按 Enter／Space 后，焦点仍在该字段时可继续预览，并完成原有显式来源定位；焦点移出后只关闭预览，保留固定选择。鼠标选择不保留这种焦点预览。
- 鼠标选中字段名或实际值（含标签、提取及数组单元格）后按 Esc 取消固定，不给原本没有焦点框的目标新增细蓝框，焦点仍留在同一控件。下一次键盘操作恢复可见焦点；原本已显示的键盘焦点框不受影响。
- 低置信度表格填充由 `#FFE8EC` 改为 `#F6C5CC`，来源高亮、表格值标签、徽标与图例共用；标量低置信度 `#FCE8E6`、低分文字 `#9B1C1C`、分数和阈值判定不变。
- Ctrl／Command + 滚轮及触控板 pinch 在指针处缩放；普通滚轮保留滚动。手动缩放以 25%–300% 为常规范围，同时保留原本超出该范围的 Fit page 能力，不替代源格式与渲染容量限制。
- Fields 支持搜索、低置信度过滤、上下键浏览、Enter 定位、F2 完整值及 Shift+F10 值操作；Alt+Up/Down 或拖动仅调整同级展示顺序。两种宽度分隔条可拖动、用左右键调整或双击恢复默认。
- Fields 导航工具区只保留匹配计数和上一／下一字段，不再提供“查看当前选中值”信息图标快捷入口。完整值仍可从字段主入口／数组单元格上的 F2、值菜单或折叠摘要查看。对象／数组行尾不再显示或为 `p.N` 快捷定位按钮留位；点行内空白仍可选中分组并定位来源，`Shift+F10` 值菜单和左侧翻页保持原样。名称旁不再显示 `n selected`，组级 Confidence 留空。
- 折叠对象的 Value 按原有子值顺序显示真实提取值摘要，例如 AmountDue 的 `610 USD`，不硬编码业务名称、不生成 `N properties`。所有数组（含嵌套数组）只在 Value 列保留真实 `N items`，展开／折叠时都不再在名称旁重复显示 `[数量]`；完整数组入口、F2、实际业务行号及数据不变。`0`、`false`、空字符串、`null`、空对象与未返回不混淆，展开后仍展示原有完整结构。
- 对象存在但摘要没有可显示的子值时，按所在列显示灰色斜体：标签侧为 `Not labelled`，提取侧为 `Not returned`。真正包含同样文字或显式空字符串的值仍按普通值显示；对象交互和背景不变。
- 长 Value 和折叠摘要按实际列宽单行省略，不撑高行、不挤压 Confidence 或值菜单，也不在数据层截字符串。点击折叠摘要或在字段上按 F2 可打开现有完整值详情；详情及复制使用完整原值（对象／数组为原值 JSON），不复制摘要或省略号。查看详情不展开分组、不重新定位 Source，关闭后返回对应字段焦点。
- 真实摘要沿用父级命中后的后代搜索／计数规则；低置信度仍按叶字段自身分数过滤。在仅看表格相关字段时，必要父级的摘要与摘要搜索只包含范围内值，不带出无关子字段；显式查看完整值仍保留原始对象。内嵌表格继续按内容紧凑分配列宽，保留横向滚动及真实嵌套金额列。
- 内嵌数组与 Fields 内容左缘对齐，不再额外缩进。横向滚动时，`#` 与序号列固定在真实裁剪边界，保持不透明背景，不会露出滚走的文字；业务行顺序、值操作和来源定位不变。
- 内嵌数组使用单层 1 CSS px 细网格：行分隔 `#E7EBF0`、更淡的列分隔 `#EEF1F5`，外沿／表头底线／固定序号右边界 `#DCE3EB`。保留原边框占位，仅单侧绘制可见内网格，避免相邻两格叠成 2px；固定序号去掉额外分隔阴影。列宽、原有行高、紫色交互底色、低置信度标签及独立键盘焦点不变，不修改 PDF 本身的表格线或浮层位置。
- Hover 与固定选中使用同一靛紫系区分层级：源区临时框 `#8063B5`、固定框 `#5B21B6`；Fields 普通行、折叠父级及数组单元格 hover 为 `#EEE7FF`，实际选中／整组选中为 `#E5DAFF`，表格关联范围为更淡的 `#F8F5FF`。hover 采用更柔和的中紫轮廓与稍明显的浅紫底色，使左右视觉强度更接近，但不把细框和大面积底色强行设成同一色值。左右 hover 联动，不自动展开或滚动；选中优先，已选项再次被指向时不会变浅。
- PDF Fields 选中普通对象时，有无标签均只高亮对象行；展开只显示子字段，不给子行添加选中底色。直接选中子值才高亮该子行；选中数组、图片分组和表格关联范围的既有背景规则不变。选中对象仍可定位它的全部真实来源。源区固定层最后绘制，预览已选字段或其选中后代时复用固定框、不重复叠描，浮层／定位状态仍独立。交互轮廓使用 `geometricPrecision` 抗锯齿，保留原线宽／坐标与框距，避免小数像素硬对齐导致四边粗细不一；只作用于显示框，不改变语义填充、真实命中或原文。交互底色上的中性次要文字为 `#526276`，正文、低置信度标签及键盘焦点样式不变。
- 数组当前单元格对应的行号／列标题用更淡的 `#F8F5FF` 背景提示，不染无关行列、不叠加粗框或加粗底线；键盘导航仅显示单层细焦点线。左侧来源点击对所有 Fields 目标统一采用约 1 秒的 `#D8C6F2` 到静态背景渐淡，不闪描边；减少动态效果时仅保留静态背景，右侧选择、悬停及标签恢复不重放强调。
- 点击源表格后，Fields 临时进入 `Related fields only`，集中展示已有的关联对象／数组及其完整子结构，不新建 Document Tables 分组、不重排原始字段。关联字段块用连续浅紫底，当前具体值用稍深底色；粉色低置信度标签不变。
- 在相关字段里选值、看详情或复制时仍保留范围；搜索／筛选继续生效。`Show all` 恢复进入范围前的展开、纵向和数组横向位置，不撤销你在范围内明确修改的搜索／筛选，也不改写已保存排序。范围内暂时禁用拖拽、Alt 排序和 Reset Field Order。
- 悬停范围外的源值不会退出范围；明确选择范围外的源字段会退出并定位该字段，清除选择或换文档也会退出。无可靠表格关联时只提示，不进入空的限定范围。`Show all` 只关闭限定范围，保留当前选择及关联提示；关闭详情时可安全回到恢复后的折叠父级。
- 非受控顺序、阈值、高亮及布局偏好按分析器、API 版本和真实字段结构隔离，保存在当前浏览器；不存提取值，不同步账号。读取损坏、不兼容或写入失败会明确提示，不静默覆盖，损坏记录需显式重置。受控排序的保存职责仍属于宿主。
- Fields、Markdown、Paragraphs、Figures、Signatures、Info、Result 按实际返回数据启用。Fields 只在当前 content 有结构化 fields 时显示；没有 fields（例如 prebuilt-layout）时，即使有原生 tables 也隐藏 Fields，默认显示非空 Markdown；没有 Markdown 时回退到其他适用视图。独立 Tables 标签已移除；源表格直接定位现有 Fields，不增加 Document Tables 分组或原生表格副本。无 fields 时点击源表格保留当前视图并明确提示无对应字段，不切回隐藏的 Fields。原始表格内容、跨度、缺口及解析问题仍保留在 Result。源视图不因切换标签而重建，字段展开、筛选与各视图滚动位置保留。
- Paragraphs 使用按连续来源页集合分组的紧凑列表，不重排或合并服务返回的段落；跨页组显示全部页码，无来源组明确标注。页标题使用整行浅灰蓝底、12.5px／600 深色字和细底线，单行高度约 33px，不使用选中态紫色或卡片外框。移除每段卡片外框和重复标题／页码行，保留全局序号、role 及多区域计数，完整来源说明仍可通过提示和无障碍描述查看。正文为 12.5px／20px 行高，单行项约 33px；长正文和连续长字符完整换行，不默认截断、折叠或添加内部滚动。整行选择、悬停、键盘和原文定位行为不变；专属样式不影响 Figures／Signatures 卡片。
- Paragraphs 页标题使用与 Fields 一致的展开／收起箭头，整条标题可点击，也支持 Enter／Space；默认全部展开，换结果后恢复展开。每个连续页组独立折叠，只隐藏右侧段落，不重排编号、不清除左侧固定选择或改变原文视口。新的明确原文定位请求会自动打开目标所在组并定位一次，不转移键盘焦点；悬停或旧选中状态不会撤销手动收起。正文不单独折叠，不持久化搜索或折叠偏好。
- Paragraphs 底部说明改为 Fields 同款 44px 工具栏：左侧按名称／路径／正文搜索，中间上一段／下一段按匹配顺序循环并显示当前位置，右侧 Settings 提供 `Collapse all pages`／`Expand all pages`。段落导航会选中并聚焦目标、打开所在页组并定位原文；没有选中匹配项时，Next 从首项开始、Previous 从末项开始。搜索临时展开匹配页组，页级及批量折叠暂时禁用，清空后恢复手动折叠状态；无匹配时明确提示并禁用导航。原文选中项若被搜索隐藏则明确提示，不清空搜索、不撤销手动折叠。设置与 Info 共用弹层，保持操作后的弹层、Esc／外部关闭及焦点行为一致。
- Info 替代 Metadata 标签，按所有 `result.contents[*].metadata`（依 content 顺序分组）、顶层 `usage`、`result.infos`、`result.warnings` 的固定顺序展示。使用类似 Fields 的只读名称／值树形表格，所有层级默认展开，可手动折叠；不提供 Copy 控件、字段来源、Confidence 或排序。保留返回的空对象／数组、`null`、`0`、`false` 和空字符串；不存在的分组不补造，四类属性全部缺失时隐藏 Info。支持完整操作响应及 inner result，不绑定 Preview；不修改原始 Result 或任何配置。
- Info 底部不显示说明文字，改用与 Fields 相同的 44px 底栏、右侧 Settings 齿轮和设置弹层；只提供 `Collapse all groups`／`Expand all groups`，作用于所有非空对象和数组分组，包括当前隐藏的后代。操作后弹层保持打开，无可展开分组时禁用两项；Esc／关闭按钮恢复齿轮焦点，点击或聚焦外部关闭但不抢回焦点。换结果关闭设置并恢复默认全部展开，不改变 Fields 或任何配置。
- metadata 统一使用 `metadata → contents[0] / contents[1] → 各自属性` 的树结构，单 content 也保留 `contents[0]`；只显示实际返回 metadata 的 content，并保留原始零基序号和 JSON Pointer 路径。metadata 总组和各 content 可独立折叠。Info 正文沿用 Fields 的 12.5px 常规字重和 20px 行高，顶层标题 600、嵌套组 500，项目数为 11px 次要文字；infos、warnings 及其他嵌套数组的自动标签统一小写 `item 1`，不改变原字段名或值的大小写，计数区分 `1 item`／`2 items`。空分组保留同层标题底色且没有无效展开按钮。长名称单行省略并保留完整悬停／无障碍文本，长值完整换行显示，不截断原值。

- Info 中数值映射型 `usage.tokens` 折叠时，在右侧值列显示模型名及计数；只有同模型名精确匹配的 `-input`／`-output` 成对计数合并为 `模型 (in 数值 / out 数值)`，模型组按首次出现顺序排列并以分号分隔。不同模型不混合，未知或未配对的键（包括其他计数类型）保留原名及数值。摘要固定单行、与普通行同高，超出省略；优先省略模型名以保留完整计数，计数本身仍放不下时也明确省略，不撑宽或增高。悬停或键盘聚焦摘要可查看完整内容，Esc 关闭提示，点击或 Enter／Space 展开后返回原始子行并恢复左侧展开按钮焦点。只截断摘要，不改变原值、默认展开状态或其他分组；空值及非计数结构仍按原树显示。

字符串源仅接受 HTTP、HTTPS 和宿主拥有的 blob URL，不是文件系统路径或 data URL。请求使用 `credentials: "same-origin"`，跨源需要匿名 CORS，不额外附加凭据或 Authorization。宿主拥有的 blob URL 仍由宿主释放；调用方 buffer 和原始 JSON 不被修改。

### Vite 资源交付

已验证的构建宿主为 Vite 8，其他构建链未验证。宿主配置：

```ts name="宿主 vite.config.ts"
import { defineConfig } from "vite";
import { viewerAssets } from "cu-viewer/vite";

export default defineConfig({
    plugins: [viewerAssets()],
});
```

`viewerAssets()` 是仅在 Node 构建端导入的可选入口。它在开发时提供允许列表中的 PDF Worker、字体、CMap、WASM、ICC、Markdown Worker 及 HEIF 资源，构建时复制到输出目录；不提供任意文件读取或源文件服务器。

默认目录为 `build.assetsDir/pdfjs` 和同级 `markdown`、`heif`。可使用 `viewerAssets("assets/pdfjs")` 指定布局，但目录必须位于构建输出内，并与打包后 Viewer 入口解析的相对资源路径匹配。不要从源文件的跨域 origin 加载 Viewer 的 Worker/字体。

<a id="result-views"></a>
## 当前结果交互

从原始 JSON 识别 `2025-11-01`、`2026-06-01-preview` 和 `2027-01-01`。标签按下列顺序根据选中 content 的适用非空数据出现，Info 例外：它汇总完整响应，保留明确返回的空值；不显示 disabled 占位，未知属性保留在 Result。

Tab 栏按可用宽度展示，放不下的标签收进右侧 `...` 下拉菜单，不再横向滚动。选择菜单项后切换视图，并让当前标签保持可见；支持方向键、Home/End 和菜单 Esc 关闭。不再提供 Code 标签。

| 视图 | 行为 |
| --- | --- |
| Fields | 统一提取值、标签参考与三列对照；无独立 Label tab。数组按下标以双表呈现，搜索覆盖两侧值；按叶子值统计并筛选完整数组。置信度只取值自身的分数，匹配背景与低置信度描边独立。仅有原生表格且无标签／字段时仍不补造 Fields 数据。 |
| Markdown | 在 Worker 中完整解析 Markdown、GFM 和 CU HTML 表格并安全清理，再按页／块展示。合法表题保留，普通表格在面板内换行，超宽时横向滚动；跨页引用和表格先解析、后分页，脚本和危险 URL 等不能执行。 |
| Paragraphs | 保留返回顺序、role/页码，选择定位真实来源。 |
| Figures | 按连续来源页分组的轻量图文列表，保留真实裁剪、ID、类型、caption、description 和 footnotes；支持折叠、搜索、循环导航和双向来源联动。 |
| Signatures | 使用已加载 source 的真实区域裁剪及返回 metadata；不补造图片或签名状态。 |
| Info | 所有 content 的 metadata、usage、infos、warnings 按固定顺序展示；只读名称／值层次表默认全部展开，可折叠，无 Copy 控件，不改变原值。 |
| Result | 完整原始输入/envelope，包括原有 usage，不显示内部标准化模型；初次打开根展开，同一结果保留展开、集合分页和滚动位置。`span` 和 `spans` 可悬停查看对应 Markdown；长字符串使用摘要与可搜索的 View Full Text。 |

有多个结果条目时，`contents` 按钮显示当前文件名、类型图标和条目数。弹层按路径分组，保留原始零基索引，纯目录不可选且不编号；悬停或用键盘移动焦点可在底部查看完整 `path`。选中文件或有结果的 ZIP 容器后关闭弹层；无法预览的文件标注 `Result only`。没有可用路径时只显示索引。

切换标签不重挂 Source，不重置页码、缩放、旋转、平移或固定项/区域索引；切换 content 是另一操作，会重算适用视图。

### Result 原文查阅

- 同一份原始结果往返 Tab 或切换 content 后，保留 JSON 展开节点、集合页码和阅读位置；更换源文件、结果或标签输入时重置。这些状态只留在当前 Viewer 内存中，不写入浏览器偏好或 azd 配置。
- 当前 `contents` 条目内，有后代 `source` 的节点可用定位图标一次高亮本页所有有效区域，不受 JSON 折叠或分页影响。`sections` 和 `2027-01-01` 的 `styles` 条目可按 span 定位：用同一条目的单词偏移匹配，只合并同页同一行上紧邻的命中词。有后续命中时，深紫底、白字带箭头的 `Continues on page N` 按钮固定在左侧 PDF 预览区右下角，不随缩放或拖动移动。点击跳到下一处有高亮的页并保留定位；手动翻页也保留定位。右侧 Result 的文字提示不变，切换条目或离开 Result 时清除定位。单条 `source` 仍支持悬停预览和点击坐标定位。
- `sections` 和 `styles` 数组行也可整组定位（`Locate all spans`），无需先展开。当前页的词／行高亮只绘制一次。`sections` 整组定位保留每个命中章节（含子章节）的独立虚线外框；`styles` 整组和单项定位只显示词／行高亮，不画外围虚线框。章节单项仍不加外框；空数组不显示整组按钮。章节、样式和后代 `source` 组的定位优先保留已有命中的当前页，否则跳到首个可预览的命中页；没有可预览命中时只提示。
- Result 定位只在需要时移动左侧 PDF 视口，让视野外的高亮可见，不改变缩放或右侧 JSON 的阅读位置。整组无法一次显示时，保留已经完整可见的命中，否则把最近的命中带入视野。
- 再次点击已选中的 Result 定位按钮（提示为 `Clear location`）会清除定位、PDF 高亮和续接按钮，不改变页码、缩放或滚动位置。Esc 或点击原文空白处仍可清除；拖动左侧原生滚动条只移动视口，不清除定位。
- 悬停单数 `span`、`spans` 数组或其中的单个条目，显示类似 Fields、带尖角的自定义浮层，替代浏览器原生 tooltip。识别不限制父节点，适用于 OCR 单词的 `span` 以及 `styles` 下的 `spans`；只显示该 content 的 `markdown` 截取值，不附加 offset、length 或编码说明。多段之间只换行、不额外插入空行，保留片段本身的换行。展开按钮聚焦时显示同一预览；浮层优先放在 Span 文字右侧，不遮挡 `offset` 和 `length`，右侧放不下时改放展开条目下方或标题上方。Escape 或滚动可关闭；浮层避开视口边缘，不被 JSON 滚动区裁切。索引尊重 `stringEncoding` 的 `codePoint`／`utf16`／`utf8` 单位，缺省为 `codePoint`，遵循 [AnalysisResult 契约](https://learn.microsoft.com/en-us/javascript/api/@azure/ai-content-understanding/analysisresult?view=azure-node-latest)。不按 JSON 转义后的显示文本截取，也不借用其他 content。无原文、非法范围或切开 Unicode 字符时明确提示；长／多条预览明确标注缩略，不改原值。
- View Full Text 内提供完整显示字面量的、不区分大小写的字面量搜索，不把输入当正则表达式；支持匹配计数、前后循环定位、搜索框内 Enter／Shift+Enter，以及窗口内 Ctrl／Command+F 聚焦搜索。匹配序号像 PDF 页码一样可编辑，输入后按 Enter 直接跳转，非法序号不改变当前匹配。查询 `\n` 等按窗口中可见的转义序列匹配。Copy 始终复制原始值。
- 搜索覆盖离屏内容，分时索引可取消，只为可见片段生成合并高亮；保留原有 HTML／转义语法颜色和大文本虚拟化。上述功能只影响 Result，不改 PDF、Fields、labels 或 Legend。

Figures 参考 Paragraphs 的页分组和 44px 底部工具栏，但保留图片区：空间足够时图文并排，窄结果区自然换行，不裁去说明或拉伸预览。只折叠连续相同来源页集合，不重排或合并原始条目；无来源和跨页范围明确显示。搜索覆盖名称、ID、类型、role、完整 caption／description／footnotes 和页信息，过滤期间临时展开匹配项并禁用折叠，清空后恢复手动状态。前后导航循环选择并聚焦匹配项；新的原文选择只展开并揭示目标组一次，不抢走左侧焦点。被搜索隐藏的来源选择会提示，不自动清除搜索或事后重放定位。折叠和过滤会释放隐藏条目的裁剪画布，但不清除左侧固定选择或改写输入；这些查看状态不写入配置。Signatures 的卡片布局不变。

原文叠加层分开绘制：

- `pages[].words[]` 保留解析及原始 Result 数据，但不在默认界面绘制常驻黄色 OCR 层，也不重画原文文字。
- Tab 层按字段／单元格自身的置信度显示语义填充；容器级真实来源仅作中性回退，不把父级分数借给子值。Markdown/Info/Result 不保留其他 Tab 的来源框。
- 固定与临时预览状态独立；普通字段／单元格的预览框与固定框统一为完整实线，但不因此变成固定选择，段落等其他视图保留原预览样式。紧凑下方浮层显示值与已有 Confidence／N/A，段落只显示 Content。实际移动或明确聚焦才预览，临时预览不翻页或滚动；长值在有界内容区滚动。
- 左侧不显示表格小图标、Rows/Columns 悬停预览或独立弹窗。点击真实表格空白／边框会切到 Fields，展开并强调有可靠来源关联的现有对象、数组或字段范围；多个相关字段同时标记，不默认选第一个值。已有提取字段／单元格值的点击优先保留原定位语义。
- 关联仅依赖同页真实多边形的完整包含关系，不按表号、名称或文本猜测；来源同时落入多个重叠版面表格时不自动选择。无对应或关联不明确时显示提示，原始表格可在 Result 查看；不清除搜索／筛选，被隐藏的对应字段有数量说明。
- 真实表格区域支持 Enter／Space 定位及上下键浏览，保持源页、缩放、旋转、平移和源区焦点；拖动仍只平移。表格跨页来源导航保持缩放。普通标签往返不重放定位，仍保留 Fields 纵向及内嵌数组横向位置。

显式选择优先使用当前页上的真实来源，否则导航到可用来源页，保留缩放／旋转；仅在目标或其完整下方浮层不可见时最小调整视口。两者已完整可见时不移动，悬停空间不足只保留轮廓。键盘可操作字段、折叠、标签和控件，Source viewport 用方向键平移。Esc 按菜单／设置／详情／选择分层处理，不清除另一个嵌入实例。无效页码／文件／JSON／来源会明确提示，源文件失败不隐藏有效结果，无来源不画虚构区域。

<a id="implementation-limits"></a>
## 实现限制与安全策略

以下是当前实现边界，不是产品 SLA：

- 所有 Markdown 均在同源静态 Worker 中完整解析和安全清理，再建立分页与内容块索引；不先切开原文解析，避免丢失跨页引用或 HTML 表格结构。超过 50,000 字符的文档按独占一行的 CU `<!-- PageBreak -->` 标记分页，小文档保留连续阅读；代码围栏内的同名文本不作为分页。
- 50,000 字符／3,000 节点是普通页的静态展示预算，不是拒绝查看的限制。大型单页按块及长文本片段虚拟化，复杂表格按可见行列加载，保留表头和单元格跨度；长单元格具有独立滚动区，完整内容仍可到达，不以超限提示替代正文。
- Worker 首次打开 Markdown 时与界面懒加载并行启动，主线程按需请求片段并使用有界缓存；往返标签复用文档，更换结果、content、source 或卸载时释放。Worker 或格式化异常仅影响 Markdown，明确显示错误并提供重试、原文查看，不卸载 PDF 或其他结果视图。
- 虚拟化仅挂载可视内容；浏览器原生查找与锚点跳转不能保证覆盖离屏内容，不等同于全量搜索。极端文档仍受浏览器内存约束，不承诺任意体量的固定解析时间。
- JSON 统一复用可保留查阅状态的分页树，集合每页最多 100 项。500,000 序列化字符／20,000 值是同步校验预算，更大数据分时验证且同一结果复用验证缓存，并非拒绝查看的限制。超过 4,000 个 UTF-16 代码单元的字符串显示约 240 单元的明确摘要、总字符数与 View Full Text，不修改原值或截断代理对。
- 在 Fields 选中字段后直接切到 Result，会打开当前 content 对应的原始 JSON 路径和集合页，滚动并高亮该字段。只展开字段本身，显示 `valueString`、`confidence`、`spans` 等直接属性，不递归展开子节点。对照模式定位提取侧；只有标签、没有对应原始节点时不跳转。定位只执行一次，保留 JSON 搜索、其它分支及 PDF 位置。
- azd 宿主在 **Result** 后提供 **Config**。点击 **Extract schema** 才读取当前内容的完整分析器定义（与 `analyzer show` 相同）；像 `prebuilt-layout` 这样没有返回字段的结果显示 **Get Analyzer Configuration**。打开本地缓存结果或切换标签不访问 CU。Config 复用 Result 的 JSON 搜索、分页和展开／折叠。先在 Fields 选字段，或点击 Result 值旁的链接图标，再切到 Config 可定位对应定义。点击字段定义的准星会定位原文但不切标签；手动切回 Fields 或 Result 会定位同一个提取实例。数组优先保留当前所选实例，否则选择首个有可用来源的实例；没有返回值或坐标时会提示，不猜测原文位置。按 Esc 清除字段定位和提示，包括没有提取实例的定义，不离开 Config。
- Result 中可定位的 `source` 键带有定位图标和下划线。同页悬停立即用浅紫填充和虚线边框预览，只有目标超出 PDF 视口时才临时滚动；只有其他页有来源时，停留约 300 ms 会临时跳页。未点击就移开会恢复原页、缩放、滚动位置和固定高亮；仅键盘聚焦不滚动或翻页。点击整行或按 Enter 直接定位，当前页有来源就保留，否则跳到首个可用来源页；更深的紫色填充和实线边框表示固定，右侧行保留勾标。填充不遮住原文。拖选坐标或打开 View Full Text 不会固定定位。按 Escape 可清除高亮。
- Result JSON 底部与左侧 Preview 同高，搜索框与同宽面板的 Fields 搜索框左对齐且等宽；`Collapse all` 和 `Expand all` 靠右直接可用，无需打开设置。搜索不区分大小写，按 JSON 的显示字面量匹配键名和值，覆盖折叠节点、其他分页及长字符串全文。两个箭头之间显示可编辑的当前匹配序号和只读总数，输入序号后按 Enter 可直接跳转；无效输入会提示范围，不改变当前匹配。点击箭头或在搜索框内按 Shift+Enter／Enter 可继续循环跳转。Viewer 会自动展开路径、切到命中页并高亮匹配，不筛掉其他内容或改变 PDF 页码；长字符串摘要之外的命中显示附近原文片段。超大结果会提示无法一次展开全部，原树、分页及搜索仍可使用。
- 全文窗口以与 Result 一致的 JSON 字符串形式只读显示完整值，保留 `\n`、`\t`、`\"` 等转义文本，不展开为实际换行或制表符。HTML 标签／注释使用蓝色，JSON 转义使用紫色，跨可视分片保持颜色连续；只给安全文本添加颜色，不解析或执行 Markdown／HTML，也不加载字符串内的图片。内置搜索用稀疏索引计数并定位整个字面量，支持在前后箭头之间输入匹配序号后按 Enter 跳转，点击箭头不会选中正文。搜索取消过时查询；仅可见片段生成高亮，密集相邻命中合并绘制。Copy 保持复制完整原始字段值，不额外添加 JSON 引号或转义。Escape／关闭后恢复触发按钮和 JSON 树滚动位置，不清除源文档选择；更换数据会关闭旧窗口。原生选择仍只保证覆盖已挂载片段，复制完整原值应使用 Copy。循环引用或非 JSON 值仍明确报错，不伪装成部分成功。
- Info 的既有大小防护和 Tables 的 20,000 网格位置限制不变；所有分段与分页均不改写调用方数据。
- Markdown 的 `figures/<id>`（或 `./figures/<id>`）图片引用按当前 content 的真实 Figure ID 与来源区域，复用已加载原文的本地裁剪预览；不请求图片链接，不改变左侧页码。沿用 Figures 预览的最长边 320 CSS px 上限，使用原文真实内容并保持比例，不附加卡片边框；多来源区域依返回顺序显示。
- 本地图片预留真实裁剪比例，避免异步加载时撑开布局；图片密集页也纳入虚拟化预算，离屏／切页时取消裁剪并释放画布。缺失、重复 ID、无来源或裁剪失败只在图片位置明确提示，不隐藏正文。其他图片仍替换为省略说明，普通文字不会按名称猜测或替换成 Logo。
- 剪贴板使用宿主 Clipboard API，权限不足或不可用明确报错，不伪装复制成功。
- Worker、bitmap、URL 和画布按归属取消/清理；HEIF 解码有 30 秒截止保护，不代表解码延迟 SLA。HEIF 图像序列、AVIF 当前不支持。

### 宿主 CSP

独立使用方测试验证过如下页面/Worker 策略，不是所有宿主的通用保证：

```text name="已验证的生产宿主 CSP"
default-src 'self';
script-src 'self';
worker-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' blob: data:;
font-src 'self';
connect-src 'self';
object-src 'none'
```

几何/布局使用内联样式；PDF 和 Markdown 不要求脚本 eval 或 Blob Worker。HEIF Worker 编译 WebAssembly，其 `script-src` 需增加 `'wasm-unsafe-eval'`，不是通用 JavaScript `'unsafe-eval'`。Vite 开发宿主另需自己的 loopback HMR WebSocket origin。

<a id="validation"></a>
## 开发验证

按变更范围选择现有命令，不为文档修改重跑全部浏览器矩阵：

```powershell name="类型、lint 和单元检查"
npm run typecheck
npm run lint
npm run test:unit
```

```powershell name="浏览器与独立安装包检查"
npm run test:e2e
npm run verify:performance
npm run verify:consumer
```

E2E 独占 `127.0.0.1:5173`，请先停止本机开发服务。它以 `test` 模式启动项目内置样例，不复用已有开发服务；Large PDF 回归同时验证开发与生产构建的资源加载。

运行 `npm run verify:performance` 会固定检查内置 Large PDF 的每个 Markdown 分页、全部表格及 JSON 最后一个原始段落，并应用现有交互／主线程／内存预算。它直接选择 Large PDF 入口，无需配置环境变量或提供机器外部文件，不调用 Analyze。

独立验证器构建 tgz，在仓库外安装 React 18/19 各自依赖并检查开发/生产、类型、资源和 CSP，不使用源码别名或共享 node_modules。默认 E2E 不包含该独立矩阵。几何、性能和压力测试沿用现有工程阈值，不将其扩展为产品 SLA。

消费者验证使用 npm `11.21.1`（CI 已固定）。本机 npm `10.9.9` 在 Vite 可选 peer 依赖图上触发 `edgesOut` 内部错误；不是通过忽略 peer 依赖绕过。无需修改项目依赖或全局 npm，可选用：

```powershell name="使用兼容npm验证组件消费者"
npm exec --yes --package=npm@11.21.1 -- npm run verify:consumer
```

### 构建统一 Release 资源（维护者）

需要 Node.js、Bash 4+、Info-ZIP `zip`/`unzip`、`jq`，以及 GNU coreutils/findutils（含 `sha256sum`、`sort -z`、`realpath`、`cp --parents`）。推荐 Linux CI；Windows 在已补齐这些工具的 Git Bash 中运行。不需要 Python、PowerShell 或 .NET：

```bash name="生成本地Viewer发布候选"
npm run package:release -- --viewer-version 0.1.0-preview.1
```

产物直接位于已忽略的 `dist-viewer`，只有 `viewer.zip` 和 `manifest.json`，不输出到任何语言包的资源目录。[Bash 打包脚本](scripts/package-release.sh)保留固定顺序／时间戳／文件权限、许可证、资源大小和完整性检查，并在写入前拒绝缺失 Worker、字体、解码器或懒加载面板的不完整构建。已有产物被修改或目录中存在未知文件时拒绝覆盖；缺失工具明确失败，不自动安装或回退到 Python/PowerShell。

ZIP 压缩实现切换到 Info-ZIP，容器字节/SHA-256 可能变化，但解码后的资源和 schema 2/protocol 1 契约不变。固定工具链下重复导出保持确定性，不受源文件时间、权限或时区影响；以新清单记录的摘要为准，不沿用旧 ZIP 摘要或替换已经发布的同版本资源。

schema 2 清单包含 `viewerVersion`、`protocolVersion: 1`、归档及逐文件大小/SHA-256。默认版本来自 [package.json](package.json)，也可通过上述参数指定合法 SemVer，且必须与 GitHub Release 的 `v<版本>` 标签对应。维护者审核后在同一 Release 中发布这两个文件；本命令只生成本地候选，不提交、上传或发布。

各原生宿主应按 SemVer 查找协议兼容、同时包含两份资源的非草稿 Release，验证后以原子活动记录启用缓存；损坏缓存明确报告并重新获取，失败更新保留旧活动版本。宿主运行不依赖 Node/npm/gh；Go 不依赖 Python。此处定义多语言契约，不代表本仓库实现了新的语言宿主。

宿主提供页面同目录下的 `session.json`（`source`、`name`，以及 `result`／`labels` 至少一项）。普通预览的 `source` 必须是同源、同会话路径的 URL。没有独立源预览时传 `source: null`，须提供 `result`，不提供 `labels` 或原始输入下载路由。ZIP 会话可附加 `contentSources`，将服务返回的完整 `contents[*].path` 映射到同会话的 `archive-source/` 预览路由；只读取当前选中的成员。`result` 是同一次分析的完整 JSON，`labels` 是本地标签文件的完整 JSON。可选 `warnings` 是需要页面明确显示的字符串数组。标签会话不要求分析响应，也不提供 analyzer `fieldOrderUrl`；即使同时提供两类数据，标签对照的显示顺序也不写入 analyzer 偏好。仅监听 loopback，校验 Host/Origin，按 CSP 提供已校验资源，不开放文件目录。分析后查看失败保留输出，不重新分析。`azd ai cu analyze <本地文件> --view` 只接受单一本地文件，不扩展批量、目录、URL 或 Python 的离线 `--result` 入口。

### 脚本与验证边界

`build:viewer` 是通用页面构建，`package:release` 是唯一 Release 打包入口；它只生成本地候选，不创建或上传 GitHub Release。原 `export:viewer` 已更名，不保留重复入口。不再构建 Python wheel/sdist，不在本仓库维护各语言 CLI 的本地服务实现和安装包测试。

| 脚本 | 保留原因 |
| --- | --- |
| [package-release.sh](scripts/package-release.sh) | `npm run package:release`：使用 Bash、Info-ZIP、jq 和 SHA-256 工具生成跨语言共用的 Release ZIP/清单，不上传发布。 |
| [verify-packed-consumers.mjs](scripts/verify-packed-consumers.mjs) | `npm run verify:consumer`：构建实际 npm tgz，在隔离的 React 18/19 宿主中安装、类型检查、构建，并验证开发/生产的 Chrome/Edge；保留 TypeScript/npm 集成门禁。 |
| [verify-rich-result-build.mjs](scripts/verify-rich-result-build.mjs) | `npm run verify:bundle` 调用：检查 npm/演示入口不超过 500,000 字节、详情懒加载分包和 HEIF 解码器摘要；性能验证也复用它。 |

图片测试样本已经固定并纳入仓库，开发期生成器已删除；回归直接读取现有样本。保留所有图片、许可、来源说明和哈希，不在构建/测试时重新生成。

HEIC 重建脚本及其 npm/定时 CI 入口已删除，不再自动重编译或复现解码器。运行与打包直接使用已审核的预编译资源；保留源码/锁文件、许可证/SBOM，以及构建哈希检查和浏览器解码回归。

打包回归为 `npm run test:release`，使用 Node.js 内置测试运行器直接验证 Bash 脚本，从打包子进程 PATH 排除 Python/PowerShell，并独立解码 ZIP 核对清单、内容、排序、时间和权限。可设置 `CU_VIEWER_TEST_EXPORT` 为真实 Release 资源目录，额外验证完整归档及清单。CI 的独立 Ubuntu Release 作业构建资源、执行回归并上传候选，不自动创建 GitHub Release。

前端行为继续由组件单测、演示 E2E 和实际 npm 消费者矩阵覆盖。Go/Python/C# 的下载、缓存、服务和安装生命周期测试归各自 CLI 仓库；已删除的独立 Python 宿主测试不再列为当前验收入口。

[视觉参考](tests/e2e/visual.spec.ts-snapshots)用于保持已批准的项目外观，不是逐像素复制 Studio。普通运行不自动更新参考；外观意图变化先评审。样本来源、许可、哈希和预期值见[样本清单](tests/fixtures/manifest.json)，计划及验证摘要见[英文开发计划](docs/dev-plan.md#verification)。

源码库不保留构建目录、测试输出、缓存或历史静态原型。测试基线、原始样本和带许可的 HEIF 预构建资源是开发/运行输入，需要保留；普通构建无需 Rust。`node_modules` 仅是已忽略的本地依赖目录，不进入分发。

<a id="supplementary-validation"></a>
### 验证边界

现有自动化覆盖键盘、焦点和 ARIA 行为；实际读屏未经验证，不宣称已通过。

## 许可证与分发

主项目为 [MIT](LICENSE)。PDF.js 和其他前端依赖的通知见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)；当前 HEIF 为 MIT OR Apache-2.0 的 `heic-rs` WASM。[codec 来源说明](codecs/heic-rs-wasm/README.md)、[包内许可/SBOM](assets/heif)及[样本原许可](tests/fixtures/LICENSE.txt)保留在各自目录。

正常 npm 构建不需要 Rust 或 PowerShell。未来解码器更新需要单独审核源码、生成资源、许可/SBOM 和浏览器回归，不能只替换二进制或放宽预期摘要。分发时保留第三方许可和通知；包当前为私有候选，不自动公开发布。
