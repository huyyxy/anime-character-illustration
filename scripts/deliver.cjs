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
execFileSync(process.execPath, [path.join(__dirname,'regions.cjs'),'verify',src,plan,job], {stdio:'inherit'})
const files = ['proof.png','final.png']
if (manifest.version === 2) {
  for (const edit of read('metrics.json').edits) files.push('proofs/'+edit.id+'.png')
}
fs.mkdirSync(out)
const copied = []
let createdProofs = false
try {
  if (manifest.version === 2) {
    fs.mkdirSync(path.join(out, 'proofs'))
    createdProofs = true
  }
  for (const name of files) {
    const target = path.join(out,name)
    fs.copyFileSync(path.join(job,name), target, fs.constants.COPYFILE_EXCL)
    copied.push(target)
    if (manifest.version === 2 && hash(target) !== manifest.hashes[name])
      throw Error('Output changed during export: ' + name)
  }
} catch (error) {
  for (const target of copied) fs.rmSync(target, {force:true})
  if (createdProofs) fs.rmdirSync(path.join(out,'proofs'))
  fs.rmdirSync(out)
  throw error
}
