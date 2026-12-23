// Pixel checks establish where an edit landed. Artistic quality still needs visual review.
const path = require('node:path')
const fs = require('node:fs')
const sharp = require(require.resolve('sharp', {paths: [process.cwd(), __dirname]}))
const {save, hash, intersects} = require('./objects.cjs')

function extract(pixels, stride, [x,y,width,height]) {
  const result = Buffer.allocUnsafe(width*height*3)
  for (let row = 0; row < height; row++) {
    const offset = ((row+y)*stride+x)*3
    pixels.copy(result, row*width*3, offset, offset+width*3)
  }
  return result
}

function changed(before, after, offset) {
  for (let channel = offset; channel < offset+3; channel++) {
    if (Math.abs(before[channel] - after[channel]) >= 3) return true
  }
  return false
}

function capture(state, region, pixels) {
  return region.targets.map(id => {
    const object = state.objects.get(id)
    const focus = object.focus ?? object.box
    const before = extract(pixels, state.width, focus)
    return {object, focus, before}
  })
}

function checkCoverage(state, region, mask) {
  const [left, top, width] = region.box
  for (const id of region.targets) {
    const item = state.objects.get(id)
    const [x,y,w,h] = item.focus ?? item.box
    let core = 0
    for (let row=0; row<h; row++) {
      const offset = (y-top+row)*width+x-left
      for (let col=0; col<w; col++) {
        if (mask[offset+col] >= 128) core++
      }
    }
    if (core < Math.ceil(w*h*0.01)) throw Error('Mask misses focus area: ' + id)
  }
}

function measure(state, region, meta, pixels, mask, targets, sampling=1) {
  const [left, top, width, height] = region.box
  // A magnified patch has fewer samples. Shrinking cannot restore lost detail.
  const scaleX = meta.width / width * sampling
  const scaleY = meta.height / height * sampling
  for (const {object, focus, before} of targets) {
    const [x,y,w,h] = focus
    const after = extract(pixels, state.width, focus)
    let core = 0
    let delta = 0
    for (let row=0; row<h; row++) {
      for (let col=0; col<w; col++) {
        if (mask[(y-top+row)*width+x-left+col] < 128) continue
        core++
        if (changed(before, after, (row*w+col)*3)) delta++
      }
    }
    if (delta < Math.ceil(w*h*0.01))
      throw Error('No substantial change inside target and mask core. Inspect focus: ' + object.id)
    const ratio = Math.min(scaleX, scaleY)
    const belowGoal = ['S','A'].includes(object.priority) && ratio < 1.5
    const metric = {
      id: object.id, region: region.id, crop: region.box, returned: [meta.width, meta.height],
      registration: region.registration ?? 'auto',
      outputPixels: object.box.slice(2), estimatedPixels: [Math.round(object.box[2]*scaleX), Math.round(object.box[3]*scaleY)],
      ratio: Number(ratio.toFixed(3)), belowGoal, maskCorePixels: core, changedCorePixels: delta
    }
    state.history.set(object.id, metric)
    if (belowGoal) console.warn(object.id + ': sampling ' + metric.ratio + 'x. Tighten the crop or document review.')
  }
}

function withMargin([x,y,w,h], width, height) {
  const margin = Math.min(64, Math.max(12, Math.round(Math.max(w,h)*0.12)))
  const left = Math.max(0, x-margin)
  const top = Math.max(0, y-margin)
  return [left, top, Math.min(width,x+w+margin)-left, Math.min(height,y+h+margin)-top]
}

function image(pixels, width, height) {
  return sharp(pixels, {raw: {width,height,channels:3}})
}

async function comparison(state, base, final, item) {
  const area = withMargin(item.box, state.width, state.height)
  const [left, top, width, height] = area
  const [x,y,w,h] = item.focus ?? item.box
  const before = extract(base, state.width, area)
  const after = extract(final, state.width, area)
  let count = 0
  for (let row=y-top; row<y-top+h; row++) {
    for (let col=x-left; col<x-left+w; col++) {
      if (changed(before, after, (row*width+col)*3)) count++
    }
  }
  if (count < Math.ceil(w*h*0.01)) throw Error('Change lost in final composite: ' + item.id)
  const file = path.join(state.job, 'proofs', item.id + '.png')
  const raw = {width, height, channels:3}
  const background = '#262123'
  const pair = sharp({create: {width:width*2+6, height, channels:3, background}})
  await pair.composite([{input:before,raw,left:0,top:0},{input:after,raw,left:width+6,top:0}]).png().toFile(file)
  return area
}

async function overview(state, ids) {
  const width = 720
  const height = 360
  const columns = Math.max(1, Math.ceil(Math.sqrt(ids.length/6)))
  const background = '#262123'
  const tiles = []
  for (const [index,id] of ids.entries()) {
    const file = path.join(state.job, 'proofs', id + '.png')
    const input = await sharp(file).resize(width-6,height-6,{fit:'contain',background}).png().toBuffer()
    tiles.push({input, left:index%columns*width, top:Math.floor(index/columns)*height})
  }
  const layout = {width:columns*width, height:Math.ceil(ids.length/columns)*height, channels:3, background}
  await sharp({create:layout}).composite(tiles).png().toFile(path.join(state.job, 'proof.png'))
}

async function retainedViews(state, pixels, targets) {
  const items = targets.filter(item => state.plan.commercial && item.layer === 'keep' &&
    ['S', 'A'].includes(item.priority))
  if (items.length) fs.mkdirSync(path.join(state.job, 'retained'))
  const views = []
  for (const {id, box} of items) {
    const area = withMargin(box, state.width, state.height)
    const [, , width, height] = area
    const file = 'retained/' + id + '.png'
    const destination = path.join(state.job, file)
    await image(extract(pixels, state.width, area), width, height).png().toFile(destination)
    const sha256 = hash(destination)
    state.record.hashes[file] = sha256
    views.push({id, file, area, sha256})
  }
  return views
}

async function finish(state, pixels) {
  const {width, height, job, plan, history, objects, record} = state
  // Claim the destination before writing any output, even when two jobs race.
  fs.mkdirSync(path.join(job, 'proofs'))
  const base = await sharp(state.base).removeAlpha().raw().toBuffer()
  const final = image(pixels, width, height)
  await final.clone().resize({width:1220,withoutEnlargement:true}).png().toFile(path.join(job, 'preview.png'))
  await final.png().toFile(path.join(job, 'final.png'))
  const files = ['metrics.json', 'preview.png', 'proof.png', 'final.png']
  // An earlier edit is not evidence that a later problem was repaired.
  const pending = new Set(state.followUp)
  const targets = Array.from(objects.values())
  for (const item of targets) {
    const edit = history.get(item.id)
    if (!edit) {
      if (item.layer !== 'keep') pending.add(item.id)
      continue
    }
    edit.proofArea = await comparison(state, base, pixels, item)
    files.push('proofs/'+item.id+'.png')
  }
  const ids = targets.filter(item => history.has(item.id)).map(item => item.id)
  await overview(state, ids)
  const recheck = targets.filter(item => plan.regions.some(region =>
    !region.targets.includes(item.id) && intersects(region.box, item.box))).map(item => item.id)
  const views = await retainedViews(state, pixels, targets)
  const metrics = {reviewVersion:plan.commercial ? 4 : 3, width, height, commercial:plan.commercial, objects:targets,
    edits:ids.map(id => history.get(id)), pending:[...pending], recheck, retainedViews:views}
  save(path.join(job, 'metrics.json'), metrics)
  for (const name of files) record.hashes[name] = hash(path.join(job, name))
  save(path.join(job, 'checksums.json'), record)
  console.log('Pending:', metrics.pending, 'Check adjacent or overlapping objects:', recheck)
}

module.exports = {capture, measure, finish, checkCoverage}
