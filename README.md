# 动漫人物插画创作与精修

一个用于单幅角色插画的 Codex 技能。给出人物设定、动作和场景，或提供已有作品与要修改的位置。技能会先确定画风、画幅和取景，再按可见物件规划局部重绘，生成同倍率对照，便于检查细节。

![七种画风示例](assets/styles/gallery.png)

图中依次为 G 日系商业精绘、A 剧场动画海报、B 剧情卡面厚涂、C 国风典藏插画、D 韩系言情封面、E 游戏角色宣发、F 漫画特装扉页。也可以直接描述其他画法。

## 安装

在 macOS 或 Linux 上，把仓库克隆到本地技能目录。已有同名技能时请先备份自己的修改。

```sh
git clone https://github.com/huyyxy/anime-character-illustration.git "${CODEX_HOME:-$HOME/.codex}/skills/anime-character-illustration"
```

完整创作与局部重绘需要支持图像生成和编辑的 Codex 环境。合成与验证脚本使用 Node.js 和 sharp。可在独立的插画工作目录中安装依赖，已测试的组合为 Node.js 26 和 sharp 0.35.6。

```sh
npm install --no-save sharp@0.35.6
```

## 试用

在 Codex 新对话中输入以下示例，或换成自己的角色设定。

> $anime-character-illustration 用 G 日系商业精绘画一张 3:4 竖幅全身插画。傍晚的海边，一位年轻的灯塔看守人扶着铜灯回望港口，风吹起深蓝外套，远处船帆隐在薄雾里。

已有插画时，附上原图并说明要保留的部分。

> $anime-character-illustration 只精修铜灯提手、玻璃反光和手指接触处。保留人物表情、原始尺寸与背景虚实，附修改前后对照。

## 工作流程

- [技能入口](SKILL.md)说明从接收需求到交付的流程。
- [物件分析](references/object-analysis.md)和[精修优先级](references/priority.md)说明如何选择局部重绘区域。
- [脚本工作流](references/workflow.md)包含画布、裁片、配准合成、验收与导出命令。
- [逐物件验收](references/inspection.md)说明如何复查成图。脚本验证文件和记录的一致性，画面质量仍需目视检查。

输出画布尺寸与原生生成尺寸可能不同。建议结合原尺寸局部对照判断实际改善。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。
