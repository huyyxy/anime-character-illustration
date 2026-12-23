const fs=require('fs'),path=require('path')
const sharp=require(require.resolve('sharp',{paths:[process.cwd(),__dirname]}))
const objects = require('./objects.cjs')
const proofs = require('./proofs.cjs')
const [mode,src,config,folder]=process.argv.slice(2)
if (!folder || !['canvas','crop','merge','verify','verify-round'].includes(mode))
  throw Error('canvas source.png longEdge|original canvas.png OR crop|merge|verify-round|verify source.png plan.json job')
const plan = mode === 'canvas' ? {} : JSON.parse(fs.readFileSync(config,'utf8'))
const {regions,scale=1,proof=[],longEdge,commercial=false}=plan
const v2 = plan.version === 2
const file=name=>path.join(folder,name+'.png')
const clip=(a,b,c)=>Math.max(b,Math.min(a,c))
async function raw(f,w,h){return sharp(f).removeAlpha().resize(w,h,{fit:'fill'}).raw().toBuffer()}
function lum(b){let l=new Float32Array(b.length/3);for(let i=0;i<l.length;i++)l[i]=.3*b[i*3]+.6*b[i*3+1]+.1*b[i*3+2];return l}
function registration(a,b,w,h){
let nx=Math.ceil(w/4)+1,ny=Math.ceil(h/4)+1,n=nx*ny,dx=new Float32Array(n),dy=dx.slice()
for(let d of [8,4,2,1]){
let u=dx.slice(),v=dy.slice()
for(let k=0;k<n;k++){
let x=clip(k%nx*4,0,w-1),y=clip(Math.floor(k/nx)*4,0,h-1),best=1e9
for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++){
let tx=Math.round(dx[k]+i*d),ty=Math.round(dy[k]+j*d),err=0,m=0
for(let r=y-5*d;r<=y+5*d;r+=d)for(let c=x-5*d;c<=x+5*d;c+=d){
if(c<0||c>=w||r<0||r>=h)continue
let diff=a[r*w+c]-b[clip(r+ty,0,h-1)*w+clip(c+tx,0,w-1)]
err+=Math.min(2500,diff*diff);m++
}
err=err/m+12*(i*i+j*j)+.06*(tx*tx+ty*ty)
if(err<best){best=err;u[k]=tx;v[k]=ty}
}}
for(let p=0;p<d+2;p++){
for(let k=0;k<n;k++){
let l=k%nx?k-1:k,r=k%nx<nx-1?k+1:k,t=k>=nx?k-nx:k,b=k<n-nx?k+nx:k
dx[k]=(u[k]*2+u[l]+u[r]+u[t]+u[b])/6;dy[k]=(v[k]*2+v[l]+v[r]+v[t]+v[b])/6
}u.set(dx);v.set(dy)}
}
return {dx,dy,nx}}
function sample(buf,o,s,t,x,y){return (buf[o]*(1-x)+buf[o+s]*x)*(1-y)+(buf[o+t]*(1-x)+buf[o+t+s]*x)*y}

// Both point pairs use local pixel centres, after resizing the edit to the crop.
// Inverse sampling maps a destination in the crop to the corresponding edit pixel.
function fixedAlignment({id, box:[,,w,h], registration: reg = 'auto'}) {
  if (reg === 'auto') return null
  if (reg === 'none') return {x:x=>x, y:(_,y)=>y}
  const pair = points => Array.isArray(points) && points.length === 2 &&
    points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) &&
      p[0] >= 0 && p[0] <= w-1 && p[1] >= 0 && p[1] <= h-1)
  if (reg?.mode !== 'similarity' || !pair(reg.crop) || !pair(reg.edit))
    throw Error('Expected auto, none or similarity with two local crop and edit points: '+id)
  const [[x0,y0],[x1,y1]] = reg.crop, [[u0,v0],[u1,v1]] = reg.edit
  const dx=x1-x0, dy=y1-y0, du=u1-u0, dv=v1-v0
  const norm=dx*dx+dy*dy
  if (norm < 1 || du*du+dv*dv < 1) throw Error('Separate anchors by at least one pixel: '+id)
  const a=(dx*du+dy*dv)/norm, b=(dx*dv-dy*du)/norm
  return {
    sampling: Math.min(1, Math.hypot(a,b)),
    x:(x,y)=>u0+a*(x-x0)-b*(y-y0),
    y:(x,y)=>v0+b*(x-x0)+a*(y-y0)
  }
}

async function createMask(region, canvasWidth, canvasHeight, fixed) {
  const {box:[left,top,width,height], polygon, blur=6} = region
  const outline = polygon ?? [[left,top],[left+width,top],[left+width,top+height],[left,top+height]]
  const points = outline.map(point => point.join(',')).join(' ')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"
    viewBox="${left} ${top} ${width} ${height}">
    <rect x="${left}" y="${top}" width="100%" height="100%" fill="black"/>
    <polygon points="${points}" fill="white"/></svg>`
  const mask = await sharp(Buffer.from(svg)).removeAlpha().greyscale().blur(blur).raw().toBuffer()
  if (v2) {
    // Match the feathered edge used for painting and for target coverage.
    for (let y=0; y<height; y++) {
      for (let x=0; x<width; x++) {
        const edge = Math.min(left ? x : Infinity, top ? y : Infinity,
          left+width < canvasWidth ? width-x : Infinity,
          top+height < canvasHeight ? height-y : Infinity)
        const index = y*width+x
        mask[index] = Math.round(mask[index]*clip((edge-1)/10,0,1))
        if (fixed && mask[index]) {
          const u = fixed.x(x,y), v = fixed.y(x,y)
          if (u < -1e-6 || v < -1e-6 || u > width-1+1e-6 || v > height-1+1e-6)
            throw Error('Alignment maps the feathered mask outside the edit. Widen crop or revise anchors: '+region.id)
        }
      }
    }
  }
  return mask
}

async function cropRegions(state) {
  // Preflight all regions before spending any image-edit calls.
  for (const region of regions) {
    const output = file('crop-'+region.id)
    if (fs.existsSync(output)) throw Error('Already exists '+output)
    if (state) {
      const mask = await createMask(region,state.width,state.height,fixedAlignment(region))
      proofs.checkCoverage(state,region,mask)
      console.log('Crop', region.id, region.box)
    }
  }
  fs.mkdirSync(folder,{recursive:true})
  for (const {id,box:[left,top,width,height]} of regions) {
    await sharp(src).extract({left,top,width,height}).png().toFile(file('crop-'+id))
  }
}

async function blendRegion(region, state, pixels, canvasWidth, canvasHeight, scale) {
  const {id,box:[left,top,width,height]} = region
  const editFile = file('edit-'+id)
  const cropFile = file('crop-'+id)
  const meta = await sharp(editFile).metadata()
  if (Math.abs(meta.width*height/(meta.height*width)-1) > .025)
    throw Error('Check crop aspect ratio: '+id)
  const original = await raw(cropFile,width,height)
  const expected = await sharp(src).extract({left,top,width,height}).removeAlpha().raw().toBuffer()
  if (!original.equals(expected)) throw Error('Crop mismatch: '+id)
  const resized = await raw(cropFile,meta.width,meta.height)
  if (resized.equals(await raw(editFile,meta.width,meta.height)))
    throw Error('Copied or resized crop: '+id)

  // Bound the search grid only. The returned painting is composited at delivery size.
  const gridScale = state ? Math.min(1,1024/Math.max(width,height)) : 1
  const gridWidth = Math.max(2,Math.round(width*gridScale))
  const gridHeight = Math.max(2,Math.round(height*gridScale))
  const fixed = fixedAlignment(region)
  let grid
  if (!fixed) {
    const reference = gridScale < 1 ? await raw(cropFile,gridWidth,gridHeight) : original
    const reducedEdit = await raw(editFile,gridWidth,gridHeight)
    grid = registration(lum(reference),lum(reducedEdit),gridWidth,gridHeight)
  }
  const mask = await createMask(region,canvasWidth,canvasHeight,fixed)
  const targets = state ? proofs.capture(state,region,pixels) : []
  const views = proof.filter(([x,y,w,h]) => x < left+width && x+w > left && y < top+height && y+h > top)
  const outputWidth = width*scale
  const outputHeight = height*scale
  const edit = await raw(editFile,outputWidth,outputHeight)
  let visible = false
  for (let y=0; y<outputHeight; y++) {
    for (let x=0; x<outputWidth; x++) {
      const localX = x/scale
      const localY = y/scale
      let alpha = mask[y*width+x]/255
      if (!state) {
        // Older plans feather at the original crop scale before final downsampling.
        const j = Math.min(Math.floor(localX),width-2)
        const k = Math.min(Math.floor(localY),height-2)
        const edge = Math.min(left ? localX : Infinity, top ? localY : Infinity,
          left+width < canvasWidth ? width-localX : Infinity,
          top+height < canvasHeight ? height-localY : Infinity)
        alpha = sample(mask,k*width+j,1,width,Math.min(1,localX-j),Math.min(1,localY-k))/255
        alpha *= clip((edge-1)/10,0,1)
      }
      if (alpha < .001) continue
      let px, py
      if (fixed) {
        px = clip(fixed.x(x,y),0,outputWidth-1)
        py = clip(fixed.y(x,y),0,outputHeight-1)
      } else {
        const {dx,dy,nx} = grid
        const gx = localX*(gridWidth/width)/4
        const gy = localY*(gridHeight/height)/4
        const offset = Math.floor(gy)*nx+Math.floor(gx)
        const strength = scale*clip(1.2-alpha,.08,1)
        const shiftX = strength*(width/gridWidth)*sample(dx,offset,1,nx,gx%1,gy%1)
        const shiftY = strength*(height/gridHeight)*sample(dy,offset,1,nx,gx%1,gy%1)
        px = clip(x+shiftX,0,outputWidth-1.001)
        py = clip(y+shiftY,0,outputHeight-1.001)
      }
      const ix = Math.min(Math.floor(px),outputWidth-2), iy = Math.min(Math.floor(py),outputHeight-2)
      const input = (iy*outputWidth+ix)*3
      const output = ((top*scale+y)*canvasWidth*scale+left*scale+x)*3
      for (let channel=0; channel<3; channel++) {
        const old = pixels[output+channel]
        const next = sample(edit,input+channel,3,outputWidth*3,px-ix,py-iy)
        pixels[output+channel] = Math.round(old*(1-alpha)+alpha*next)
        if (!state && !visible && pixels[output+channel] !== old) {
          visible = views.some(([a,b,w,h]) => left+localX >= a && left+localX < a+w &&
            top+localY >= b && top+localY < b+h)
        }
      }
    }
  }
  if (state) proofs.measure(state,region,meta,pixels,mask,targets,fixed?.sampling)
  else if (!visible) throw Error('No changed pixels in proof: '+id)
  console.log(id)
}

async function main(){

if (mode === 'canvas') return objects.canvas(src,config,folder)
if (plan.version !== undefined && ![1,2].includes(plan.version)) throw Error('Unknown plan version')
if (!v2 && commercial && mode !== 'verify')
  throw Error('不支持：新商业精修须使用第 2 版计划和指定模型委派。')
if (!v2 && (mode === 'verify-round' || plan.objects || plan.previous ||
    regions?.some(r => r.targets || r.registration !== undefined)))
  throw Error('Object plans require version: 2')
if (v2 && (mode === 'verify' || mode === 'verify-round'))
  return objects.verify(src,config,folder,mode === 'verify')
const {width:W,height:H,hasAlpha,orientation,space}=await sharp(src).metadata()
if (v2 && space !== 'srgb') throw Error('Use an upright sRGB canvas')
if (!Array.isArray(regions) || !regions.length) throw Error('Missing regions')
const edge=Math.max(W,H)
if(longEdge!==undefined&&(!Number.isInteger(longEdge)||longEdge<2))throw Error('Invalid longEdge')
const S=longEdge?Math.ceil(longEdge/edge):scale
const ratio=longEdge?longEdge/edge:S
const fw=Math.round(W*ratio),fh=Math.round(H*ratio)
if(hasAlpha||orientation>1||!Number.isInteger(S)||S<1||!regions.length)throw Error('Use upright RGB, positive integer scale and non-empty regions')
function check([x,y,w,h]){
 if(![x,y,w,h].every(Number.isInteger)||x<0||y<0||w<2||h<2||x+w>W||y+h>H)throw Error('Invalid rectangle '+[x,y,w,h])
}
const state = v2 ? objects.prepare(src,config,folder,plan,W,H) : null
const ids=new Set()
for(const {id,box,polygon} of regions){
 check(box)
 if(typeof id!=='string'||!/^[a-z0-9_-]+$/i.test(id)||ids.has(id))throw Error('Invalid or duplicate id '+id)
 ids.add(id)
 if(polygon && (polygon.length<3||polygon.some(p=>p.length!==2||!p.every(Number.isFinite))))throw Error('Invalid polygon')
}
proof.forEach(check)
if (mode === 'crop') return cropRegions(state)
if (state) objects.snapshot(state)
if(!state && !proof.length)throw Error('Missing proof rectangles')
const manifest=path.join(folder,'checksums.json')
const inputs=[src,config,...regions.flatMap(({id})=>[file('crop-'+id),file('edit-'+id)])]
function hashes(paths){
 return paths.map(f=>require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex'))
}
if(mode==='verify'){
 const actual=await sharp(file('final')).metadata()
 if(actual.width!==fw||actual.height!==fh)throw Error('Final dimensions mismatch')
 const saved=JSON.parse(fs.readFileSync(manifest,'utf8'))
 const files=[...inputs,file('preview'),file('proof'),file('final')]
 if(JSON.stringify(saved)!==JSON.stringify(hashes(files)))throw Error('Files changed after merge')
 const review=JSON.parse(fs.readFileSync(path.join(folder,'review.json'),'utf8'))
 const filled=v=>typeof v==='string'&&v.trim().length>0
 if(commercial){
  const art=review.art
  for(const key of ['candidate','performance','interaction','materials','light','outsidePlan','finalComparison']){
   if(!filled(art?.[key]))throw Error('Missing art review: '+key)
  }
  if(art.pass!==true)throw Error('Art review incomplete')
 }
 if(review.pass!==true||!filled(review.overview))throw Error('Overall review incomplete')
 for(const id of ids){
  const row=review.regions?.[id]
  if(row?.pass!==true||![row.editSource,row.detail,row.boundary].every(filled))throw Error('Review incomplete: '+id)
 }
 console.log('Files and review records verified')
 return
}
const initial=state ? null : hashes(inputs)
for(const n of ['final','proof','preview'])if(fs.existsSync(file(n)))throw Error('Already exists '+file(n))
const orig=await raw(src,W*S,H*S)
for (const region of regions) await blendRegion(region,state,orig,W,H,S)
if (state) return proofs.finish(state, orig)
let im=sharp(orig,{raw:{width:W*S,height:H*S,channels:3}})

if(fw!==W*S||fh!==H*S){
 const scaled=await im.resize(fw,fh,{fit:'fill'}).raw().toBuffer()
 im=sharp(scaled,{raw:{width:fw,height:fh,channels:3}})
}
await im.clone().resize({width:1220,withoutEnlargement:true}).png().toFile(file('preview'))
const images=[],width=600
let top=0
for(const [x,y,w,h] of proof){
 const height=Math.round(h*width/w)
 for(const side of [0,1]){
 const z=side?ratio:1
 const input=await (side?im.clone():sharp(src)).extract({left:Math.round(x*z),top:Math.round(y*z),width:Math.round((x+w)*z)-Math.round(x*z),height:Math.round((y+h)*z)-Math.round(y*z)}).resize(width,height,{fit:'fill'}).png().toBuffer()
 images.push({input,left:side*(width+6),top})
 }
 top+=height+8
}
if(images.length)await sharp({create:{width:2*width+6,height:top-8,channels:3,background:'#262123'}}).composite(images).png().toFile(file('proof'))
await im.png().toFile(file('final'))
fs.writeFileSync(manifest,JSON.stringify([...initial,...hashes([file('preview'),file('proof'),file('final')])]),{flag:'wx'})
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
