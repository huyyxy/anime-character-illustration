// The host authorizes and runs agents. These checks bind their reported
// decisions to the planned edits and the reviewed composite.
const fs = require('node:fs')
const path = require('node:path')

const model = 'gpt-6.3-astra'
const filled = value => typeof value === 'string' && value.trim().length > 0
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))

function checkRole(row, effort, stage) {
  const label = effort === 'high' ? '高' : '中'
  if (row?.model !== model || row.reasoning_effort !== effort || !filled(row.agent))
    throw Error(`不支持：${stage}缺少指定的 GPT-6.3 Astra（${label}）调用记录，禁止降级。`)
  if (row.pass !== true) throw Error(`${stage}未通过，停止后续步骤。`)
}

function checkDecision(row, effort, stage) {
  checkRole(row, effort, stage)
  if (!filled(row.detail)) throw Error(stage + '缺少看图结论。')
}

function checkAssignments(report, review = {}) {
  const medium = [report.access.medium, report.planning, report.prompts, review.round]
  const high = [report.access.high, report.structure, report.repair, review.final]
  const agents = new Set(medium.filter(Boolean).map(row => row.agent))
  if (high.some(row => row && agents.has(row.agent)))
    throw Error('不支持：同一子代理不能兼任中、高两档。')
}

function preflight(job) {
  const file = path.join(job, 'experts.json')
  if (!fs.existsSync(file))
    throw Error('不支持：缺少 GPT-6.3 Astra（中、高）的委派预检记录。')
  const report = read(file)
  for (const effort of ['medium', 'high']) {
    const row = report?.access?.[effort]
    if (row?.pass !== true)
      throw Error(`不支持：GPT-6.3 Astra（${effort === 'high' ? '高' : '中'}）委派预检未通过。`)
    checkRole(row, effort, '权限预检')
  }
  checkAssignments(report)
  return report
}

function checkPlan(report, plan) {
  const {planning, structure, repair} = report
  checkDecision(planning, 'medium', '母版评审与本轮规划')
  if (typeof planning.complex !== 'boolean' || typeof planning.difficult !== 'boolean')
    throw Error('规划须明确是否涉及复杂结构或疑难返工。')
  if (planning.complex || structure !== undefined) checkDecision(structure, 'high', '复杂结构分析')
  if (planning.difficult || repair !== undefined) checkDecision(repair, 'high', '疑难返工决策')
  const targets = plan.regions.flatMap(region => region.targets)
  const required = planning.required
  if (!Array.isArray(required) || required.length !== targets.length ||
      !targets.every(id => required.includes(id)))
    throw Error('本轮裁片目标与专业规划的必修物件不一致。')
}

function checkPrompts(report, plan) {
  checkRole(report.prompts, 'medium', '局部重绘提示词')
  for (const region of plan.regions) {
    if (!filled(report.prompts.byRegion?.[region.id]))
      throw Error('缺少当前裁片的专业重绘提示词：' + region.id)
  }
}

function checkReview(job, plan, review, hashes, final) {
  if (!hashes['experts.json']) throw Error('未绑定本轮专业判断记录。')
  const report = preflight(job)
  checkPlan(report, plan)
  checkPrompts(report, plan)
  const {round, final: approval} = review.experts ?? {}
  checkDecision(round, 'medium', '本轮独立复审')
  if (round.agent === report.planning.agent || round.agent === report.prompts.agent)
    throw Error('本轮复审须使用未参与规划和提示词设计的独立子代理。')
  if (!filled(hashes['final.png']) || round.sha256 !== hashes['final.png'])
    throw Error('独立复审与当前合成图不符。')
  if (final || approval !== undefined) {
    checkDecision(approval, 'high', '商业终审')
    if (approval.sha256 !== hashes['final.png'])
      throw Error('商业终审与当前合成图不符。')
  }
  checkAssignments(report, review.experts)
}

if (require.main === module) {
  try {
    const [mode, job, config] = process.argv.slice(2)
    if (!job || !['preflight','prompts'].includes(mode) || (mode === 'prompts' && !config))
      throw Error('Usage: experts.cjs preflight job | prompts job plan.json')
    const report = preflight(job)
    if (mode === 'prompts') {
      const plan = read(config)
      checkPlan(report, plan)
      checkPrompts(report, plan)
    }
    console.log('指定模型的委派记录检查通过。')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = {preflight, checkPlan, checkPrompts, checkReview}
