# 目标画布、分轮合成与交付

## 0. 确认委派能力

商业精修在首次生图或编辑前执行[指定模型委派](delegation.md)，先创建首轮工作目录并完成 `experts.json` 的两档实调预检。普通步骤由用户当前模型负责。权限缺失明确回复「不支持」并停止。每轮复用下面的命令时替换为当轮计划、源图和工作目录。

## 1. 工作画布

在独立工作目录保存母版 source.png。随附脚本处理朝向正确、无透明通道的 sRGB 彩图或以 RGB 存储的黑白作品。需要 Node.js 和 sharp，已用 Node 26 与 sharp 0.35.6 验证。工作目录无法解析 sharp 时在此处运行 `npm install --no-save sharp@0.35.6`。将 SKILL_DIR 设为本技能目录的绝对路径。

```sh
node "$SKILL_DIR/scripts/regions.cjs" canvas source.png 7680 canvas.png
```

数字是目标长边，按用户尺寸或约定替换，保持原尺寸用 original。只等比重采样一次，记录实际输入和输出像素，核对比例、方向与用途。以下坐标一律使用 canvas.png 的原生像素。新作、整幅精修与专业局部重绘都用第 2 版计划并设 commercial 为 true。普通非商业操作才可设 false，禁止用它跳过指定委派。

## 2. 登记物件和当轮取景

由中档按[物件识别](object-analysis.md)和[分层重绘](refinement.md)确定检查清单与本轮修改范围。复杂结构和疑难返工先取得高档决定。主模型将委派结果写入当轮 `experts.json`，把本轮必修 ID 落实到各裁片。新计划使用 `version: 2`。以下字段描述文件结构，内容只填当前任务的真实观察。

| 位置 | 必填字段 | 按需字段 |
|---|---|---|
| 计划 | `version`、`commercial`、`objects` 数组、`regions` 数组 | `previous` |
| 物件 | `id`、`box`、`priority`、`layer`、`reason` | `focus`、`parent`、`structure` |
| 裁片 | `id`、`targets` 数组、`box` 或 `padding`、`polygon`、`goal`、`anchors`、`protect` | `blur`、`registration` |

- objects 是跨轮登记的独立实例。ID 使用字母、数字、下划线或连字符。box 紧包对象可见整体，格式为左、上、宽、高，坐标从零开始。focus 可选，为 box 内实际需改善的矩形，默认用整个 box。细长、环形、空心或局部缺陷需选中实物，避免把背景或空洞当证据。parent 可选，引用已登记的上级 ID。
- priority 是 S、A、B、C 之一，layer 取 structure、object、detail 或 keep。reason 写实际依据。未安排的编辑项目自动列为 pending，终验前必须处理。只有 keep 可一直不重绘，仍须在终验时复查。
- 关键数量、连接、归属、承力或跨片连续关系按[结构检查](structure.md)登记在物件的 `structure` 对象，`rule` 写可核验关系，`basis` 写依据。有明确计数口径才填 `expected` 非负整数。结构约束可附在任一层，和绘制层级 `layer` 分开。整体需跨多个子件验证时可用单独的整体检查项，子件各自按需重绘。
- regions 只列本轮裁片，按贴回顺序。每个 targets ID 对应一个完整落在裁片内的非保留对象，同轮只能分配一次。共享裁片须同层级，每个子目标各有独立记录。parent 表示依赖关系。需精修的父项先通过前轮验收，再从其成图裁取子件。同一对象需再修可在后续计划重新引用原 ID，具体新问题也可增补独立子项。
- 取景二选一。自动外扩时在 region 内用 `"padding":0.35` 替代裁片 box，按本裁片所有目标的外接矩形向左右各扩宽度的 35%、上下各扩高度的 35%，遇画布边界截停。需非对称取景或特定比例时手填裁片 box。物件自身的 box 始终保留。所有矩形用整数像素，宽高至少为 2。crop 显示实际坐标并预检焦点能否落在蒙版主体内。
- polygon 是至少三个点组成的数组，每个点用画布绝对坐标 `[x,y]` 表示，顶点位于裁片内。blur 是画布像素下的羽化半径，按尺寸及邻边距离调整，默认 6。裁片内部边缘另有约 11 像素过渡。保护区与目标间预留羽化余量。goal、anchors、protect 分别写可核验改善、位置锚点和保护范围，文字保护要求需通过蒙版和实际检查落实。
- 用第 2 版时省略 longEdge、scale 和 proof，尺寸由工作画布确定，对照自动生成。

### 配准参数

`anchors` 仍写文字说明。`registration` 在每个裁片上单独设置。

- 省略或 `"auto"` 使用局部自动配准。仅用于小偏移。
- `"none"` 将返回图对齐到裁片尺寸后直接按蒙版贴回，跳过局部形变。
- 手动模式传对象，`mode` 为 `"similarity"`，`crop` 和 `edit` 各为两个同序对应点的数组 `[[x1,y1],[x2,y2]]`。用两点确定整片平移、旋转与等比缩放。两组点都用裁片局部像素，左上像素中心为零，先把返回图按裁片宽高换算再量 `edit`。坐标可含小数，点须在图内，每对间距至少 1 像素。有效蒙版含羽化映射到图外会报错。选点与复核见[分层重绘](refinement.md)。

## 3. 逐轮执行

```sh
node "$SKILL_DIR/scripts/regions.cjs" crop canvas.png plan.json job01
```

由中档逐张看 job01/crop-ID.png 并设计重绘提示词，主模型将原文写入 `experts.json` 的 `prompts.byRegion`，在图像编辑前执行

```sh
node "$SKILL_DIR/scripts/experts.cjs" prompts job01 plan.json
```

主模型将真实裁片明确作为图像编辑输入，保留每次工具返回原件，把通过初选的文件复制到 job01/edit-ID.png。宽高比相对误差超过 2.5% 时脚本拒绝合成。取景漂移即使比例一致也需纠正。目视比对明度色温，出现明显差异先返修。收到返回图后才确定配准参数时，另存计划，在新目录重新执行 crop，核对源图和真实裁片未变后复用原始返回。禁止用插值、滤镜或复制替代绘制。

```sh
node "$SKILL_DIR/scripts/regions.cjs" merge canvas.png plan.json job01
```

按[独立复审](inspection.md)分两次传图，先取得新中档代理的 `scan`，再对照计划、proof.png、proofs/ID.png 和 metrics.json，在原尺寸和重点放大视图复查。proof.png 为概览，按 edits 顺序从左至右逐行排列。每个 ID 的独立对照均为原生像素，左为第一轮底图，右为本轮最终合成，保留少量周边。多轮自动重做此前每项对照。需要时另裁上轮与本轮比较。

metrics.json 含物件树、本轮及历史最新裁片参数、真实返回尺寸、物件估计采样像素、目标像素、配准参数和倍率。手动相似变换放大局部时，采样估计按编辑点距与原点距之比调低，缩小时不额外上调。belowGoal 标记 S、A 级低于 1.5 倍的情况。先评估缩紧取景或拆分子件。若画法或完整结构需要保留当前取景，须在 sampling 中写清原尺寸观察和保留依据。pending 是未完成项，recheck 指示本轮裁片与其他目标框相交，复查有无误覆盖。

技术筛查在 focus 内统计有效蒙版和颜色变化。至少 1% 的焦点像素需处于蒙版主体内且有可辨数值变化（权重至少一半且至少一通道变化 3 级），并检查最终合成相对底图是否仍有变化。小而真实的修改被稀释时，依据实际缺陷缩紧 focus 后重新合成。通过该检查仍须目视辨别真实重绘与质量。重试用新目录，保留原件和上一轮计划。

## 4. 验收与衔接

将独立观察和逐项复查结果写入当前 job 的 `review.json`。新商业合成的 `metrics.json` 自动带 `reviewVersion: 4`，计划仍用第 2 版。脚本验证字段、申报的数量、待办状态与文件一致性，图像是否正确仍要目视判断。

### 每轮的 review.json

| 位置 | 内容 |
|---|---|
| 顶层 | `scan` 记录隐藏计划后看到的视线顺序、最弱或过强处及取舍。`overview` 记录本轮合成结论。`pass` 表示本轮目标是否通过。 |
| `experts` | `round` 为每轮独立中档复审，`final` 为高档商业终审。按[记录格式](delegation.md)分别绑定所审合成图的摘要。 |
| `regions` | 按本轮裁片 ID 索引。每项填 `editSource` 原始返回路径或工具标识、`detail`、`boundary`、`pass`。 |
| `objects` | 按物件 ID 索引。本轮目标逐项填 `detail`、`boundary`、`pass`。`belowGoal` 的物件另填 `sampling`，说明取景权衡与实看结果。 |
| 商业精修 S/A 级 `keep` 物件 | 打开本轮 `metrics.retainedViews` 对应的原尺寸 PNG。实际看图后，在该物件记录中填 `nativeView: {"file":"retained/<id>.png","sha256":"<该图摘要>"}`。用 `detail` 描述裁片上可定位的特征或接触，用 `boundary` 写邻接关系，用 `keepReason` 写保留此处理的依据。阶段记录中一旦声明该项通过，或做终验时，均须提供这份证据。 |
| `objects` 中的交叠项 | `metrics.recheck` 每个 ID 都要记录本轮 `boundary`。仅作相邻检查的项在阶段验收时可只填此字段。 |
| 物件验收项的 `structure` | 对本轮要验收且已登记结构的物件，按相同 ID 填 `trace` 写明走向、端点、遮挡或连接证据，`consistent` 记录是否成立。声明 `expected` 时另填同口径实际整数 `observed`，不一致无法通过。 |
| 顶层 `issues` | 必填数组。新发现且需继续修的问题按目标 ID 合并，每个 ID 填一个对象，`id` 为要修的目标 ID，`detail` 写具体缺陷。没有新增未决问题时填 `[]`，已在 `metrics.pending` 的无需重复。 |

`detail` 记录同倍率下可辨的改善或保留依据。`boundary` 记录接缝、遮挡、保护范围和相邻部件。所有说明须有内容。各级 `pass` 和适用的 `consistent` 只在实际通过时填布尔值 `true`。不能仅在备注中描述已知错误却给出通过结论。相邻项若明确未通过、结构不成立或计数矛盾，且未列入 `metrics.pending`，须填入 `issues`。

### 返工与下一轮

- **当前目标失败**。保留失败记录，回到上次通过的底图，用新目录返工。当前目标或已标通过的 ID 不能同时列为未决。新发现且独立的子件可用新 ID。
- **确定返修 ID**。在写入 `issues` 前核对新缺陷位置。已重绘物件只在原 `focus` 仍适用时沿用旧 ID。不同位置的新缺陷用独立 ID 和对应的 `focus`，按依赖关系填写 `parent`，避免扰动已通过的部位。父项重新列为待修时，先修父项再处理其子项。
- **当前修改通过，仍有其他待办**。用 `verify-round` 做阶段验收。它允许未完成的后续目标，不代表终验通过。

```sh
node "$SKILL_DIR/scripts/regions.cjs" verify-round canvas.png plan.json job01
```

- 另存下一轮计划，`previous` 指向上轮目录，相对本计划文件解析。保持 `commercial` 一致，沿用上轮 `final.png`。继承历史对象和对照。只在 `objects` 登记新增、待修重新定位或从保留转为重绘的完整物件记录，无新增填空数组。已有结构约束自动继承，不改原判断标准。
- 上轮 `issues` 的每个 ID 均须登记为非 `keep` 的修改目标。已编辑过的 ID 在安排返修的当轮直接加入 `targets`，不重复定义。尚未安排的修复留在 `metrics.pending`，直到真正重绘且通过。前轮结果被后轮破坏时按受影响目标重新处理。

```sh
node "$SKILL_DIR/scripts/regions.cjs" crop job01/final.png plan02.json job02
```

逐张检查并编辑真实裁片后再合成。

```sh
node "$SKILL_DIR/scripts/regions.cjs" merge job01/final.png plan02.json job02
```

## 5. 终验与交付

脚本可检查原尺寸裁片与合成记录是否一致，以及复审记录引用了哪张图。实际打开裁片并作美术判断由复审者完成。任何重要区域还未看清时，应继续复核；若存在可定位的问题，按上节登记并返修。

末轮 `regions` 覆盖本轮裁片，`objects` 按上表覆盖全链所有 ID，含前轮完成、低采样及保留项。保留项必须根据最新文件写原尺寸观察和相邻保护结果，直接复用计划 `reason` 会被拒绝。终验要求 `pending` 和 `issues` 均为空。另填以下顶层字段。

- `zoom` 对象的 `thumbnail`、`half`、`native`、`double` 逐项记录实际观察。
- 商业精修另填 `art` 对象的 `candidate`、`performance`、`interaction`、`materials`、`light`、`outsidePlan`、`finalComparison` 和 `pass`。不适用的项目写可见依据和替代检查。

高档代理直接看图并作商业终审。主模型仅对无待办、复审和终审都通过的版本执行下列命令。若只有一轮，用 canvas.png、plan.json 和 job01 替换下面的输入。交付目标必须为新目录且父目录存在。

```sh
node "$SKILL_DIR/scripts/regions.cjs" verify job01/final.png plan02.json job02
node "$SKILL_DIR/scripts/deliver.cjs" job01/final.png plan02.json job02 ../outputs/illustration
```

deliver 再次执行终验并一起导出 final.png、proof.png 与 proofs/ 中的逐件对照。跨轮检查输入、计划、裁片、返回图、前轮验收、成图和对照的一致性。勿改写已被下一轮引用的文件。新版商业精修同时导出 S/A 保留项的原尺寸检查图与保留依据。交付时让用户能找到逐项对照和保留依据，按需说明 ID 与物件的对应关系。

## 兼容与限制

旧商业合成的 `reviewVersion` 缺失、为 2 或 3 时按原规则复验并标明旧格式，不能声称经过新版专业委派。重新合成或继续下一轮按新要求验收。旧作无版本号或版本 1 的计划可按原参数复验导出，旧版 [example.json](example.json) 仅供复现旧坐标和倍率。不可用旧流程代替新任务验收。继续精修已交付旧作时，用指定成图建立新画布。

透明度、色彩空间或工具环境确实导致图像脚本不可用时，采用保留原始特性的等效流程，保留相同的真实裁片、原件、配准、蒙版、倍率、逐项对照和复审证据并说明替代方式。等效处理仍须按指定模型完成全部专业步骤。验证失败先排查返工，不换流程绕过。未通过的按主文标注实际完成范围。
