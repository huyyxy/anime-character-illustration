// Object plans use coordinates on the fixed delivery canvas. Earlier jobs remain immutable.
const fs = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const sharp = require(require.resolve('sharp', {paths: [process.cwd(), __dirname]}))

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', {flag: 'wx'})
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const filled = value => typeof value === 'string' && value.trim().length > 0
const identifier = id => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
const rect = box => Array.isArray(box) && box.length === 4 && box.every(Number.isSafeInteger)
const contains = ([x,y,w,h], [a,b,c,d]) => a >= x && b >= y && a+c <= x+w && b+d <= y+h
const intersects = ([x,y,w,h], [a,b,c,d]) => x < a+c && a < x+w && y < b+d && b < y+h
const relative = (dir, file) => path.relative(path.resolve(dir), path.resolve(file))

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
    const {id, box, focus, parent, priority, layer, reason} = item
    if (!identifier(id) || !['S','A','B','C'].includes(priority) ||
        !['structure','object','detail','keep'].includes(layer) || !filled(reason))
      throw Error('Object needs id, priority, layer and reason: ' + id)
    if (fileNames.has(id.toLowerCase())) throw Error('Conflicting proof filenames: ' + id)
    fileNames.add(id.toLowerCase())
    if (!rect(box) || box[2] < 2 || box[3] < 2 || !contains(bounds, box))
      throw Error('Object outside canvas: ' + id)
    if (focus !== undefined && (!rect(focus) || focus[2] < 2 || focus[3] < 2 || !contains(box, focus)))
      throw Error('Focus must be inside object: ' + id)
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

function validateAssignments(regions, objects, history, width, height) {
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
      if (parent.layer !== 'keep' && !history.has(ancestor)) throw Error('Accept the pending parent first: ' + ancestor)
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
  checkReview(plan, metrics, review, final)
  if (record.previous) readRound(path.resolve(dir, record.previous), false, seen)
  return {record, metrics}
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
  if (previous) {
    const {metrics, record} = readRound(previous, false)
    if (hash(src) !== record.hashes['final.png']) throw Error('Use the previous accepted final.png as input')
    if (metrics.commercial !== plan.commercial) throw Error('Keep the original scope across rounds')
    base = path.resolve(previous, record.base)
    objects = new Map(metrics.objects.map(item => [item.id, item]))
    history = new Map(metrics.edits.map(item => [item.id, item]))
  }
  const additions = new Set()
  for (const item of plan.objects ?? []) {
    if (additions.has(item.id)) throw Error('Duplicate object: ' + item.id)
    const old = objects.get(item.id)
    if (old && (history.has(item.id) || (old.layer !== 'keep' && item.layer === 'keep')))
      throw Error('Keep earlier edits and pending targets. Use a new child ID for a new detail: ' + item.id)
    additions.add(item.id)
    objects.set(item.id, item)
  }
  validateObjects(objects, [0,0,width,height])
  validateAssignments(plan.regions, objects, history, width, height)
  const inputs = [src, config, base]
  if (previous) inputs.push(path.join(previous, 'checksums.json'), path.join(previous, 'review.json'))
  for (const {id} of plan.regions) inputs.push(path.join(job, 'crop-'+id+'.png'), path.join(job, 'edit-'+id+'.png'))
  const record = {
    version: 2, source: relative(job, src), plan: relative(job, config),
    base: relative(job, base), previous: previous && relative(job, previous), hashes: {}
  }
  return {objects, history, base, inputs, record, job, width, height, plan}
}

function snapshot(state) {
  const files = ['metrics.json', 'preview.png', 'proof.png', 'final.png',
    ...Array.from(state.history.keys(), id => 'proofs/'+id+'.png')]
  for (const file of files) {
    const absolute = path.join(state.job, file)
    if (fs.existsSync(absolute)) throw Error('Use a new job directory: ' + absolute)
  }
  for (const file of new Set(state.inputs)) state.record.hashes[relative(state.job, file)] = hash(file)
}

async function verify(src, config, job, final) {
  const {record, metrics} = readRound(job, final)
  if (hash(src) !== record.hashes[record.source] || hash(config) !== record.hashes[record.plan])
    throw Error('Wrong source or plan for job')
  const original = await sharp(src).metadata()
  const actual = await sharp(path.join(job, 'final.png')).metadata()
  if (actual.width !== original.width || actual.height !== original.height ||
      actual.width !== metrics.width || actual.height !== metrics.height)
    throw Error('Final dimensions differ from the working canvas')
  console.log(final ? 'Final object proofs and reviews verified' : 'Round verified. Pending: ' + metrics.pending.join(', '))
}

function checkReview(plan, metrics, review, final) {
  if (review.pass !== true || !filled(review.overview)) throw Error('Overall review incomplete')
  const current = new Set()
  for (const region of plan.regions) {
    const row = review.regions?.[region.id]
    if (row?.pass !== true || ![row.editSource, row.detail, row.boundary].every(filled))
      throw Error('Region review incomplete: ' + region.id)
    for (const id of region.targets) current.add(id)
  }
  if (final && metrics.pending.length) throw Error('Unfinished objects: ' + metrics.pending.join(', '))
  const edits = new Map(metrics.edits.map(edit => [edit.id, edit]))
  for (const item of metrics.objects) {
    if (!final && !current.has(item.id)) continue
    const row = review.objects?.[item.id]
    if (row?.pass !== true || !filled(row.detail) || !filled(row.boundary))
      throw Error('Object review incomplete: ' + item.id)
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
