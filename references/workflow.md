# 目标画布、分轮合成与交付

## 1. 工作画布

在独立工作目录保存母版 source.png。随附脚本处理朝向正确、无透明通道的 sRGB 彩图或以 RGB 存储的黑白作品。需要 Node.js 和 sharp，已用 Node 26 与 sharp 0.35.6 验证。工作目录无法解析 sharp 时在此处运行 `npm install --no-save sharp@0.35.6`。将 SKILL_DIR 设为本技能目录的绝对路径。

```sh
node "$SKILL_DIR/scripts/regions.cjs" canvas source.png 7680 canvas.png
```

数字是目标长边，按用户尺寸或约定替换，保持原尺寸用 original。只等比重采样一次，记录实际输入和输出像素，核对比例、方向与用途。以下坐标一律使用 canvas.png 的原生像素。新作与整幅精修都用第 2 版计划并设 commercial 为 true，局部限定可为 false。

## 2. 登记物件和当轮取景

先按[物件识别](object-analysis.md)和[分层重绘](refinement.md)确定检查清单与本轮修改范围。第一个 plan.json 示例假设画布至少 1600 × 1600。图中人物正看表，先修腕表整体，再修表盘。示例坐标、题材、优先级和数量只适用于该假设。

```json
{
  "version": 2,
  "commercial": true,
  "objects": [
    {"id":"watch","box":[600,680,360,420],"priority":"S","layer":"object","reason":"腕带和表耳粘连，恢复连接并保护腕部轮廓"},
    {"id":"dial","parent":"watch","box":[680,745,200,200],"focus":[747,808,75,70],"priority":"S","layer":"detail","reason":"两根指针在轴心融合，恢复指针分离和原有读数"},
    {"id":"wall","box":[1200,100,350,500],"priority":"C","layer":"keep","reason":"远墙光斑有意虚化，保留景深"}
  ],
  "regions": [
    {
      "id":"wrist","targets":["watch"],"box":[460,570,640,640],
      "polygon":[[570,665],[972,650],[985,1125],[564,1125]],"blur":6,
      "goal":"表耳扣住腕带，明确弧面与皮肤的接触投影",
      "anchors":"表壳外缘、腕骨、袖口位置","protect":"手指、袖口和表盘读数"
    }
  ]
}
```

- objects 是跨轮登记的独立实例。ID 使用字母、数字、下划线或连字符。box 紧包对象可见整体，格式为左、上、宽、高，坐标从零开始。focus 可选，为 box 内实际需改善的矩形，默认用整个 box。细长、环形、空心或局部缺陷需选中实物，避免把背景或空洞当证据。parent 可选，引用已登记的上级 ID。
- priority 是 S、A、B、C 之一，layer 取 structure、object、detail 或 keep。reason 写实际依据。未安排的编辑项目自动列为 pending，终验前必须处理。只有 keep 可一直不重绘，仍须在终验时复查。
- regions 只列本轮裁片，按贴回顺序。每个 targets ID 对应一个完整落在裁片内的非保留对象，同轮只能分配一次。共享裁片须同层级，每个子目标各有独立记录。parent 表示依赖关系。需精修的父项先通过前轮验收，再从其成图裁取子件。同一对象需再修可在后续计划重新引用原 ID，具体新问题也可增补独立子项。
- 取景二选一。自动外扩时在 region 内用 `"padding":0.35` 替代裁片 box，按本裁片所有目标的外接矩形向左右各扩宽度的 35%、上下各扩高度的 35%，遇画布边界截停。需非对称取景或特定比例时手填裁片 box。物件自身的 box 始终保留。crop 显示实际坐标并预检焦点能否落在蒙版主体内。
- polygon 用画布绝对坐标圈定贴回范围，顶点位于裁片内。blur 是画布像素下的羽化半径，按尺寸及邻边距离调整，默认 6。裁片内部边缘另有约 11 像素过渡。保护区与目标间预留羽化余量。goal、anchors、protect 分别写可核验改善、位置锚点和保护范围，文字保护要求需通过蒙版和实际检查落实。
- 用第 2 版时省略 longEdge、scale 和 proof，尺寸由工作画布确定，对照自动生成。

## 3. 逐轮执行

```sh
node "$SKILL_DIR/scripts/regions.cjs" crop canvas.png plan.json job01
```

先看每张 job01/crop-ID.png。将其明确作为图像编辑输入，保留每次工具返回原件，把通过初选的文件复制到 job01/edit-ID.png。宽高比相对误差超过 2.5% 时脚本拒绝合成。取景漂移即使比例一致也需纠正。配准只处理小幅位移，目视比对明度色温，出现明显差异先返修。禁止用插值、滤镜或复制替代绘制。

```sh
node "$SKILL_DIR/scripts/regions.cjs" merge canvas.png plan.json job01
```

核对 preview.png、final.png、proof.png、proofs/ID.png 和 metrics.json。proof.png 为概览，按 edits 顺序从左至右逐行排列。每个 ID 的独立对照均为原生像素，左为第一轮底图，右为本轮最终合成，保留少量周边。多轮自动重做此前每项对照。需要时另裁上轮与本轮比较。

metrics.json 含物件树、本轮及历史最新裁片参数、真实返回尺寸、物件估计采样像素、目标像素和倍率。belowGoal 标记 S、A 级低于 1.5 倍的情况。先评估缩紧取景或拆分子件。若画法或完整结构需要保留当前取景，须在 sampling 中写清原尺寸观察和保留依据。pending 是未完成项，recheck 指示本轮裁片与其他目标框相交，复查有无误覆盖。

技术筛查在 focus 内统计有效蒙版和颜色变化。至少 1% 的焦点像素需处于蒙版主体内且有可辨数值变化（权重至少一半且至少一通道变化 3 级），并检查最终合成相对底图是否仍有变化。小而真实的修改被稀释时，依据实际缺陷缩紧 focus 后重新合成。通过该检查仍须目视辨别真实重绘与质量。重试用新目录，保留原件和上一轮计划。

## 4. 验收与衔接

逐项执行[四倍率复审](inspection.md)。在当前 job 目录写 review.json，记录真实观察。下面是待填的阶段记录，空白或 false 会阻止通过。

```json
{
  "overview":"","pass":false,
  "regions":{"wrist":{"editSource":"","detail":"","boundary":"","pass":false}},
  "objects":{"watch":{"detail":"","boundary":"","pass":false}}
}
```

阶段验收需填本轮各裁片和各目标。editSource 记实际重绘原件路径或工具结果标识。detail 写同倍率对照中具体可见的改变，boundary 写接缝、遮挡、保护区和相邻部分观察。低于目标倍率时在对应 objects 项另填 sampling。阶段通过后才将相应 pass 置 true。

```sh
node "$SKILL_DIR/scripts/regions.cjs" verify-round canvas.png plan.json job01
```

有后续任务时创建独立 plan02.json，previous 指向上一轮目录，相对当前计划文件解析。每轮自动继承对象和已通过的记录。objects 只列新增对象、需要更新定位的待处理项或由保留改为重绘的项。已验收对象保留原记录，不能丢弃待处理项。

```json
{
  "version":2,"commercial":true,"previous":"job01",
  "objects":[],
  "regions":[{"id":"pointers","targets":["dial"],"box":[580,645,400,400],
    "polygon":[[667,728],[894,733],[895,963],[661,959]],"blur":4,
    "goal":"理清指针层次及轴心","anchors":"原时刻、表圈、轴心","protect":"表耳、腕带及袖口"}]
}
```

```sh
node "$SKILL_DIR/scripts/regions.cjs" crop job01/final.png plan02.json job02
```

逐张看图并完成本轮真实编辑后执行合成。

```sh
node "$SKILL_DIR/scripts/regions.cjs" merge job01/final.png plan02.json job02
```

## 5. 终验与交付

末轮 review.json 的 regions 填本轮裁片，objects 覆盖**全链所有 ID**，包括前轮完成、低采样和保留项。保留项写原尺寸依据和保护结果。另在顶层加入以下字段，逐项填实际观察。局部限定可省略 art。不可见的商业复审项注明画面依据和替代检查。

```json
{
  "zoom":{"thumbnail":"","half":"","native":"","double":""},
  "art":{"candidate":"","performance":"","interaction":"","materials":"","light":"","outsidePlan":"","finalComparison":"","pass":false}
}
```

运行下列命令，只有一轮时用 canvas.png、plan.json 和 job01。目标必须为新目录且父目录已存在。

```sh
node "$SKILL_DIR/scripts/regions.cjs" verify job01/final.png plan02.json job02
node "$SKILL_DIR/scripts/deliver.cjs" job01/final.png plan02.json job02 ../outputs/illustration
```

verify-round 允许后续待办，verify 要求全部关闭，deliver 再次执行终验并一起导出 final.png、proof.png 与 proofs/ 中的逐件对照。跨轮检查输入、计划、裁片、返回图、前轮验收、成图和对照的一致性。勿改写已被下一轮引用的文件。交付时让用户能找到逐项对照，按需说明 ID 与物件的对应关系。

## 兼容与限制

旧作无版本号或版本 1 的 plan 可按原始参数复验导出，旧版 [example.json](example.json) 仅用于复现旧坐标和倍率，不能拿旧版流程替代新作逐件验收。继续精修旧作时以用户指定的已交付成图建立新的第 2 版画布。若透明度、色彩空间或工具环境确实导致脚本不可用，采用保留原始特性的等效流程，逐项保留相同的真裁片、原件、配准、蒙版、倍率、物件对照和复审证据并说明替代方式。验证失败先排查返工，不能换流程绕过。未能通过的按主文标注实际完成范围。
