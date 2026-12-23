// Object plans use coordinates on the fixed delivery canvas. Earlier jobs remain immutable.
const fs = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const sharp = require(require.resolve('sharp', {paths: [process.cwd(), __dirname]}))
const experts = require('./experts.cjs')

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', {flag: 'wx'})
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const filled = value => typeof value === 'string' && value.trim().length > 0
const identifier = id => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
const rect = box => Array.isArray(box) && box.length === 4 && box.every(Number.isSafeInteger)
const contains = ([x,y,w,h], [a,b,c,d]) => a >= x && b >= y && a+c <= x+w && b+d <= y+h
const intersects = ([x,y,w,h], [a,b,c,d]) => x < a+c && a < x+w && y < b+d && b < y+h
const relative = (dir, file) => path.relative(path.resolve(dir), path.resolve(file))
const normalized = text => text.normalize('NFKC').replace(/[\s\p{P}]+/gu, '')

async function canvas(source, size, out) {
  const image = sharp(source)
  const {width, height, hasAlpha, orientation, space} = await image.metadata()
  const longEdge = size === 'original' ? Math.max(width, height) : Number(size)
  if (hasAlpha || orientation > 1 || space !== 'srgb' || !Number.isSafeInteger(longEdge) || longEdge < 2)
    throw Error('Use upright sRGB without alpha and a positive long edge or original')
  if (longEdge !== Math.max(width, height)) image.resize(longEdge, longEdge, {fit: 'inside'})
  const {data, info} = await image.png().toBuffer({resolveWithObject: true})
  fs.writeFileSync(out, data, {flag: 'wx'})
  console.log(`Canvas ${width}x${height} -> ${info.width}x${info.height}. Resampling only.`)
}

function validateObjects(objects, bounds) {
  const fileNames = new Set()
  for (const item of objects.values()) {
    const {id, box, focus, parent, priority, layer, reason, structure} = item
    if (!identifier(id) || !['S','A','B','C'].includes(priority) ||
        !['structure','object','detail','keep'].includes(layer) || !filled(reason))
      throw Error('Object needs id, priority, layer and reason: ' + id)
    if (fileNames.has(id.toLowerCase())) throw Error('Conflicting proof filenames: ' + id)
    fileNames.add(id.toLowerCase())
    if (!rect(box) || box[2] < 2 || box[3] < 2 || !contains(bounds, box))
      throw Error('Object outside canvas: ' + id)
    if (focus !== undefined && (!rect(focus) || focus[2] < 2 || focus[3] < 2 || !contains(box, focus)))
      throw Error('Focus must be inside object: ' + id)
    if (structure !== undefined) {
      if (!filled(structure?.rule) || !filled(structure.basis))
        throw Error('Structure needs a testable rule and its basis: ' + id)
      if (structure.expected !== undefined &&
          (!Number.isSafeInteger(structure.expected) || structure.expected < 0))
        throw Error('Expected count must be a non-negative integer: ' + id)
    }
    const visited = new Set([id])
    let ancestor = parent
    while (ancestor !== undefined) {
      if (!objects.has(ancestor) || visited.has(ancestor)) throw Error('Invalid parent chain: ' + id)
      visited.add(ancestor)
      ancestor = objects.get(ancestor).parent
    }
  }
}

function paddedBox(items, padding, width, height) {
  const boxes = items.map(item => item.box)
  const left = Math.min(...boxes.map(([x]) => x))
  const top = Math.min(...boxes.map(([,y]) => y))
  const right = Math.max(...boxes.map(([x,,w]) => x+w))
  const bottom = Math.max(...boxes.map(([,y,,h]) => y+h))
  const dx = Math.ceil((right-left)*padding)
  const dy = Math.ceil((bottom-top)*padding)
  const x = Math.max(0, left-dx)
  const y = Math.max(0, top-dy)
  return [x, y, Math.min(width,right+dx)-x, Math.min(height,bottom+dy)-y]
}

function validateAssignments(regions, objects, accepted, width, height) {
  const assigned = new Set()
  for (const region of regions) {
    const {id, targets, polygon, goal, anchors, protect, padding} = region
    if (!Array.isArray(targets) || !targets.length || ![goal,anchors,protect].every(filled))
      throw Error('Region needs targets, goal, anchors and protect: ' + id)
    if (region.blur !== undefined && (!Number.isFinite(region.blur) || region.blur < 0.3 || region.blur > 1000))
      throw Error('Invalid feather radius: ' + id)
    for (const target of targets) {
      const item = objects.get(target)
      if (!item || item.layer === 'keep' || assigned.has(target)) throw Error('Invalid or repeated target: ' + target)
      if (item.layer !== objects.get(targets[0]).layer) throw Error('Separate layers into different crops: ' + id)
      assigned.add(target)
    }
    if (padding !== undefined) {
      if (region.box !== undefined || !Number.isFinite(padding) || padding < 0)
        throw Error('Use a non-negative padding fraction or a manual box: ' + id)
      region.box = paddedBox(targets.map(key => objects.get(key)), padding, width, height)
    }
    if (!rect(region.box)) throw Error('Missing or invalid crop: ' + id)
    for (const target of targets) {
      if (!contains(region.box, objects.get(target).box)) throw Error('Crop cuts object: ' + target)
    }
    if (!Array.isArray(polygon) || polygon.some(point => !Array.isArray(point) ||
        point.length !== 2 || !contains(region.box, [...point,0,0])))
      throw Error('Mask vertices must be inside crop: ' + id)
  }
  for (const target of assigned) {
    let ancestor = objects.get(target).parent
    while (ancestor !== undefined) {
      if (assigned.has(ancestor)) throw Error('Crop the child from the accepted parent in a later round: ' + target)
      const parent = objects.get(ancestor)
      if (parent.layer !== 'keep' && !accepted.has(ancestor)) throw Error('Accept the pending parent first: ' + ancestor)
      ancestor = parent.parent
    }
  }
}

// Each accepted predecessor binds its own input, plan, returned crops and outputs.
// Check the chain before attaching a new job or exporting a finished work.
function readRound(job, final, seen = new Set()) {
  const dir = fs.realpathSync(job)
  if (seen.has(dir)) throw Error('Cyclic job reference')
  seen.add(dir)
  const record = read(path.join(dir, 'checksums.json'))
  if (record.version !== 2) throw Error('Expected version 2 job: ' + job)
  for (const [name, expected] of Object.entries(record.hashes)) {
    if (hash(path.resolve(dir, name)) !== expected) throw Error('Changed job file: ' + name)
  }
  const plan = read(path.resolve(dir, record.plan))
  const metrics = read(path.join(dir, 'metrics.json'))
  const review = read(path.join(dir, 'review.json'))
  if (![undefined, 2, 3, 4].includes(metrics.reviewVersion))
    throw Error('Unknown review format: ' + metrics.reviewVersion)
  checkReview(plan, metrics, review, record, final)
  if (metrics.reviewVersion === 4) experts.checkReview(dir, plan, review, record.hashes, final)
  if (record.previous) readRound(path.resolve(dir, record.previous), false, seen)
  return {record, metrics, review}
}

function prepare(src, config, job, plan, width, height) {
  if (plan.version !== 2 || typeof plan.commercial !== 'boolean' ||
      (plan.scale ?? 1) !== 1 || plan.longEdge !== undefined || plan.proof !== undefined)
    throw Error('Version 2 needs commercial boolean, a fixed canvas and automatic proofs')
  if (plan.previous !== undefined && !filled(plan.previous)) throw Error('Missing previous job path')
  const previous = plan.previous ? path.resolve(path.dirname(config), plan.previous) : null
  let base = src
  let objects = new Map()
  let history = new Map()
  const followUp = new Set()
  if (previous) {
    const {metrics, record, review} = readRound(previous, false)
    if (hash(src) !== record.hashes['final.png']) throw Error('Use the previous accepted final.png as input')
    if (metrics.commercial !== plan.commercial) throw Error('Keep the original scope across rounds')
    base = path.resolve(previous, record.base)
    objects = new Map(metrics.objects.map(item => [item.id, item]))
    history = new Map(metrics.edits.map(item => [item.id, item]))
    if (metrics.reviewVersion >= 2) {
      for (const id of metrics.pending) followUp.add(id)
      for (const issue of review.issues) followUp.add(issue.id)
    }
  }
  const additions = new Set()
  for (const item of plan.objects ?? []) {
    if (additions.has(item.id)) throw Error('Duplicate object: ' + item.id)
    const old = objects.get(item.id)
    if (old && (history.has(item.id) || (old.layer !== 'keep' && item.layer === 'keep')))
      throw Error('Keep earlier edits and pending targets. Use a new child ID for a new detail: ' + item.id)
    // Retain the agreed constraint when promoting or relocating the same target.
    if (old?.structure) {
      if (item.structure !== undefined && ['rule','basis','expected'].some(
        key => old.structure[key] !== item.structure?.[key]))
        throw Error('Keep the original structure requirement: ' + item.id)
      item.structure = old.structure
    }
    additions.add(item.id)
    objects.set(item.id, item)
  }
  validateObjects(objects, [0,0,width,height])
  for (const id of followUp) {
    if (!objects.has(id) || objects.get(id).layer === 'keep')
      throw Error('Register unresolved issue as a repair target: ' + id)
  }
  const accepted = new Set([...history.keys()].filter(id => !followUp.has(id)))
  validateAssignments(plan.regions, objects, accepted, width, height)
  for (const region of plan.regions) for (const id of region.targets) followUp.delete(id)
  const inputs = [src, config, base]
  if (plan.commercial) {
    experts.checkPlan(experts.preflight(job), plan)
    inputs.push(path.join(job, 'experts.json'))
  }
  if (previous) inputs.push(path.join(previous, 'checksums.json'), path.join(previous, 'review.json'))
  for (const {id} of plan.regions) inputs.push(path.join(job, 'crop-'+id+'.png'), path.join(job, 'edit-'+id+'.png'))
  const record = {
    version: 2, source: relative(job, src), plan: relative(job, config),
    base: relative(job, base), previous: previous && relative(job, previous), hashes: {}
  }
  return {objects, history, followUp, base, inputs, record, job, width, height, plan}
}

function snapshot(state) {
  if (state.plan.commercial) experts.checkPrompts(experts.preflight(state.job), state.plan)
  const files = ['metrics.json', 'preview.png', 'proof.png', 'final.png',
    ...Array.from(state.history.keys(), id => 'proofs/'+id+'.png')]
  for (const file of files) {
    const absolute = path.join(state.job, file)
    if (fs.existsSync(absolute)) throw Error('Use a new job directory: ' + absolute)
  }
  for (const file of new Set(state.inputs)) state.record.hashes[relative(state.job, file)] = hash(file)
}

async function verify(src, config, job, final) {
  const {record, metrics, review} = readRound(job, final)
  if (hash(src) !== record.hashes[record.source] || hash(config) !== record.hashes[record.plan])
    throw Error('Wrong source or plan for job')
  const original = await sharp(src).metadata()
  const actual = await sharp(path.join(job, 'final.png')).metadata()
  if (actual.width !== original.width || actual.height !== original.height ||
      actual.width !== metrics.width || actual.height !== metrics.height)
    throw Error('Final dimensions differ from the working canvas')
  const open = new Set(metrics.pending)
  if (metrics.reviewVersion >= 2) for (const issue of review.issues) open.add(issue.id)
  let label = ''
  if ((metrics.reviewVersion ?? 0) < 3) label = 'Legacy review format (no bound native keep views). '
  else if (metrics.commercial && metrics.reviewVersion === 3) label = 'Legacy review format (no specialist verification). '
  console.log(label + (final ? 'Files and review records verified.' : 'Round records verified. Pending: ' + [...open].join(', ')))
}

function checkScan(metrics, review, current, final) {
  if (!filled(review.scan) || !Array.isArray(review.issues))
    throw Error('Record an independent scan and an issues array for this composite')
  const seen = new Set()
  for (const issue of review.issues) {
    const id = issue?.id
    if (!identifier(id) || !filled(issue.detail) || seen.has(id))
      throw Error('Each unresolved issue needs a unique target id and detail')
    if (current.has(id) || review.objects?.[id]?.pass === true)
      throw Error('Cannot accept an unresolved target: ' + id)
    seen.add(id)
  }
  if (final && seen.size) throw Error('Unresolved issues: ' + [...seen].join(', '))
  for (const id of metrics.recheck) {
    if (!filled(review.objects?.[id]?.boundary))
      throw Error('Inspect this overlapping object on the current composite: ' + id)
  }
  // A boundary-only note is allowed. An explicit failure must survive the round.
  const pending = new Set(metrics.pending)
  for (const item of metrics.objects) {
    const row = review.objects?.[item.id]
    if (!row || current.has(item.id)) continue
    if (pending.has(item.id) && row.pass === true)
      throw Error('Cannot accept a pending target: ' + item.id)
    if (row.pass === true || seen.has(item.id) || pending.has(item.id)) continue
    const observed = row.structure?.observed
    const expected = item.structure?.expected
    if (row.pass === false || row.structure?.consistent === false ||
        (expected !== undefined && observed !== undefined && observed !== expected))
      throw Error('Register the unresolved finding in issues: ' + item.id)
  }
}

function checkEvidence(item, row) {
  if (item.layer === 'keep' && normalized(row.detail) === normalized(item.reason))
    throw Error('Review the retained object on the actual composite instead of copying the plan: ' + item.id)
  if (!item.structure && row.structure === undefined) return
  const result = row.structure
  if (result?.consistent !== true || !filled(result.trace))
    throw Error('Record the visible path and resolve structural conflicts: ' + item.id)
  const expected = item.structure?.expected
  if (expected !== undefined && result.observed !== expected)
    throw Error('Count mismatch for ' + item.id + ': expected ' + expected + ', observed ' + result.observed)
}

// Look up the evidence by object so a review pasted from another crop or
// from an earlier round with changed pixels cannot certify this decision.
function retainedEvidence(metrics, record) {
  const views = new Map()
  if ((metrics.reviewVersion ?? 0) < 3) return views
  const expected = metrics.objects.filter(item =>
    metrics.commercial && item.layer === 'keep' && ['S','A'].includes(item.priority))
  if (!Array.isArray(metrics.retainedViews) || metrics.retainedViews.length !== expected.length)
    throw Error('Missing or extra native keep views for this composite')
  const entries = new Map(metrics.retainedViews.map(view => [view.id, view]))
  for (const item of expected) {
    const view = entries.get(item.id)
    const file = 'retained/' + item.id + '.png'
    if (view?.file !== file || !filled(view.sha256) || record.hashes[file] !== view.sha256 ||
        !rect(view.area) || !contains([0,0,metrics.width,metrics.height], view.area) ||
        !contains(view.area, item.box))
      throw Error('Invalid native keep evidence: ' + item.id)
    views.set(item.id, view)
  }
  return views
}

function checkReview(plan, metrics, review, record, final) {
  const views = retainedEvidence(metrics, record)
  if (review.pass !== true || !filled(review.overview)) throw Error('Overall review incomplete')
  const current = new Set()
  for (const region of plan.regions) {
    const row = review.regions?.[region.id]
    if (row?.pass !== true || ![row.editSource, row.detail, row.boundary].every(filled))
      throw Error('Region review incomplete: ' + region.id)
    for (const id of region.targets) current.add(id)
  }
  // Only new merges bind the extra review requirements in their hashed metrics.
  const strict = metrics.reviewVersion >= 2
  if (strict) checkScan(metrics, review, current, final)
  if (final && metrics.pending.length) throw Error('Unfinished objects: ' + metrics.pending.join(', '))
  const edits = new Map(metrics.edits.map(edit => [edit.id, edit]))
  for (const item of metrics.objects) {
    const row = review.objects?.[item.id]
    if (!final && !current.has(item.id) && !(strict && row?.pass === true)) continue
    if (row?.pass !== true || !filled(row.detail) || !filled(row.boundary))
      throw Error('Object review incomplete: ' + item.id)
    if (strict) checkEvidence(item, row)
    const view = views.get(item.id)
    if (view && (row.nativeView?.file !== view.file || row.nativeView?.sha256 !== view.sha256 ||
        !filled(row.keepReason)))
      throw Error('Review the current native keep view and record the reason to retain: ' + item.id)
    if (edits.get(item.id)?.belowGoal && !filled(row.sampling))
      throw Error('Review undersampled object or recrop: ' + item.id)
  }
  if (!final) return
  for (const key of ['thumbnail', 'half', 'native', 'double']) {
    if (!filled(review.zoom?.[key])) throw Error('Missing zoom review: ' + key)
  }
  if (plan.commercial) {
    for (const key of ['candidate','performance','interaction','materials','light','outsidePlan','finalComparison']) {
      if (!filled(review.art?.[key])) throw Error('Missing art review: ' + key)
    }
    if (review.art?.pass !== true) throw Error('Art review incomplete')
  }
}

module.exports = {canvas, prepare, snapshot, verify, save, hash, intersects}
