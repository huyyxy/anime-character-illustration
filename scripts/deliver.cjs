// Export only verified files. Refuse to reuse an existing output directory.
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const {hash} = require('./objects.cjs')
const args = process.argv.slice(2)
if (args.length !== 4) throw Error('Usage: deliver.cjs source.png plan.json job new-directory')
const [src, plan, job, out] = args
const read = name => JSON.parse(fs.readFileSync(path.join(job,name), 'utf8'))
const manifest = read('checksums.json')
const metrics = manifest.version === 2 ? read('metrics.json') : null
const views = metrics?.reviewVersion >= 3 ? metrics.retainedViews : []
const reviewPath = path.join(job, 'review.json')
const reviewText = fs.readFileSync(reviewPath, 'utf8')
execFileSync(process.execPath, [path.join(__dirname,'regions.cjs'),'verify',src,plan,job], {stdio:'inherit'})
if (fs.readFileSync(reviewPath, 'utf8') !== reviewText) throw Error('Review changed during verification')
const files = ['proof.png','final.png']
const folders = []
if (metrics) {
  folders.push('proofs')
  for (const edit of metrics.edits) files.push('proofs/'+edit.id+'.png')
}
let reviewIndex
if (views.length) {
  const {objects} = JSON.parse(reviewText)
  folders.push('retained')
  reviewIndex = views.map(({id, file, area}) => {
    const row = objects[id]
    files.push(file)
    return {id, area, file, observation:row.detail, boundary:row.boundary, reason:row.keepReason}
  })
}
fs.mkdirSync(out)
const copied = []
const createdFolders = []
try {
  for (const folder of folders) {
    const target = path.join(out, folder)
    fs.mkdirSync(target)
    createdFolders.push(target)
  }
  for (const name of files) {
    const target = path.join(out,name)
    fs.copyFileSync(path.join(job,name), target, fs.constants.COPYFILE_EXCL)
    copied.push(target)
    if (manifest.version === 2 && hash(target) !== manifest.hashes[name])
      throw Error('Output changed during export: ' + name)
  }
  if (reviewIndex) {
    const target = path.join(out, 'retained', 'review.json')
    const fd = fs.openSync(target, 'wx')
    copied.push(target)
    try {
      fs.writeFileSync(fd, JSON.stringify(reviewIndex, null, 2) + '\n')
    } finally {
      fs.closeSync(fd)
    }
  }
} catch (error) {
  for (const target of copied) fs.rmSync(target, {force:true})
  for (const folder of createdFolders.reverse()) fs.rmdirSync(folder)
  fs.rmdirSync(out)
  throw error
}
