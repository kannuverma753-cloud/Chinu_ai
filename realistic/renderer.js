import { AnimationClip, AnimationMixer, Box3, BufferAttribute, BufferGeometry, InstancedMesh, LoopOnce, LoadingManager, Matrix4, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

const base = new URL('realistic/assets/', document.baseURI);
const manager = new LoadingManager().setURLModifier(url =>
  url.endsWith('/Textures/colormap.png') ? new URL('car-colormap.png', base).href : url);
const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).register(parser => new VRMLoaderPlugin(parser));
const assets = new Map();
const textures = new WeakMap();
let avatarReady;
let animationSource;
const vehicleFiles = { bike: 'motorcycle', jeep: 'suv-luxury', coupe: 'sedan-sports' };
const variants = { suv: 'jeep', sedan: 'coupe', 'hatchback-sports': 'coupe', 'bmw-m4': 'coupe' };
const pendingModels = new Map();
function loadVehicle(key, type) {
  if (pendingModels.has(key)) return pendingModels.get(key);
  const loading = load((vehicleFiles[key] || key) + '.glb').then(gltf => {
    assets.set(key, vehicle(gltf.scene, type, key));
    return true;
  }).catch(error => {
    console.warn('Chinu vehicle', key, error);
    return false;
  });
  pendingModels.set(key, loading);
  return loading;
}
const joints = {
  pelvis: 'hips', spine_01: 'spine', spine_02: 'chest', spine_03: 'upperChest',
  neck_01: 'neck', Head: 'head',
};
for (const [suffix, side] of [['l', 'left'], ['r', 'right']]) {
  for (const [source, target] of Object.entries({
    clavicle: 'Shoulder', upperarm: 'UpperArm', lowerarm: 'LowerArm', hand: 'Hand',
    thigh: 'UpperLeg', calf: 'LowerLeg', foot: 'Foot', ball: 'Toes',
  })) joints[source + '_' + suffix] = side + target;
}
const load = file => loader.loadAsync(new URL(file, base).href);
function queued(key, promise) {
  promise.then(value => assets.set(key, value)).catch(error => console.warn('Chinu asset', key, error));
}
function start() {
  if (avatarReady) return avatarReady;
  animationSource = load('animations.glb').catch(error => {
    console.warn('Chinu animation library', error);
    return null;
  });
  avatarReady = Promise.all([['Cheeku', 'avatar-a.vrm'], ['Komal', 'avatar-b.vrm']].map(async ([who, file]) => {
    try {
      const [gltf, source] = await Promise.all([load(file), animationSource]);
      assets.set(who, avatar(gltf, source));
      return true;
    } catch (error) {
      console.warn('Chinu avatar', who, error);
      return false;
    }
  })).then(results => results.every(Boolean));
  return avatarReady;
}
function retarget(source, vrm, clip) {
  const tracks = [];
  const q = new Quaternion(), inverseRest = new Quaternion(), parentRest = new Quaternion();
  const sourceHips = source.scene.getObjectByName('pelvis');
  const targetHips = vrm.humanoid.getNormalizedBoneNode('hips');
  const ratio = Math.abs(targetHips.position.y / sourceHips.getWorldPosition(new Vector3()).y);
  const displacement = new Vector3();
  const restHips = sourceHips.getWorldPosition(new Vector3());
  for (const track of clip.tracks) {
    const [name, property] = track.name.split('.');
    const human = joints[name];
    const dst = human && vrm.humanoid.getNormalizedBoneNode(human);
    if (!dst) continue;
    const src = source.scene.getObjectByName(name);
    if (!src) continue;
    if (property === 'quaternion') {
      src.getWorldQuaternion(inverseRest).invert();
      src.parent.getWorldQuaternion(parentRest);
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < values.length; i += 4) {
        q.fromArray(track.values, i).premultiply(parentRest).multiply(inverseRest);
        if (vrm.meta.metaVersion === '0') q.set(-q.x, q.y, -q.z, q.w);
        q.normalize().toArray(values, i);
      }
      tracks.push(new QuaternionKeyframeTrack(dst.name + '.quaternion', track.times, values));
    } else if (property === 'position' && human === 'hips' && Number.isFinite(ratio)) {
      const values = new Float32Array(track.values.length);
      for (let i = 0; i < values.length; i += 3) {
        values[i] = dst.position.x;
        displacement.fromArray(track.values,i).applyMatrix4(sourceHips.parent.matrixWorld).sub(restHips);
        values[i + 1] = dst.position.y + displacement.y * ratio;
        values[i + 2] = dst.position.z;
      }
      tracks.push(new VectorKeyframeTrack(dst.name + '.position', track.times, values));
    }
  }
  return new AnimationClip(clip.name, clip.duration, tracks);
}
function avatar(gltf, source) {
  const vrm = gltf.userData.vrm;
  if (!vrm) throw new Error('VRM humanoid metadata is missing');
  vrm.scene.updateMatrixWorld(true);
  if (source) source.scene.updateMatrixWorld(true);
  const names = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Loop',
    'Crouch_Idle_Loop', 'Crouch_Fwd_Loop', 'Sitting_Enter', 'Sitting_Exit', 'Sitting_Idle_Loop',
    'Driving_Loop', 'Dance_Loop'];
  const mixer = new AnimationMixer(vrm.scene);
  const actions = new Map((source?.animations || []).filter(clip => names.includes(clip.name))
    .map(clip => [clip.name, mixer.clipAction(retarget(source, vrm, clip))]));
  VRMUtils.rotateVRM0(vrm);
  return { vrm, mixer, actions, parts: meshes(vrm.scene), stamp: -1 };
}
function meshes(scene) {
  const parts = [];
  scene.traverse(mesh => {
    if (mesh.isMesh) parts.push({ mesh, contexts: new WeakMap() });
  });
  return parts;
}
function splitMotorcycleWheels(scene) {
  const groups = [];
  scene.traverse(mesh => {
    if (mesh.isMesh && /tyre_rubber|wheel_paint|brake_disc_steel/i.test(mesh.name)) groups.push(mesh);
  });
  for (const mesh of groups) {
    const geometry = mesh.geometry, position = geometry.attributes.position, index = geometry.index;
    if (!index) continue;
    const split = [[],[]];
    for (let i=0;i<index.count;i+=3) {
      const a=index.getX(i),b=index.getX(i+1),c=index.getX(i+2);
      split[position.getZ(a)+position.getZ(b)+position.getZ(c)>0?1:0].push(a,b,c);
    }
    const parent = mesh.parent;
    for (let i=0;i<2;i++) {
      if (!split[i].length) continue;
      const wheel=mesh.clone();
      wheel.geometry=geometry.clone();
      wheel.geometry.setIndex(split[i]);
      wheel.userData.wheelPivot=new Vector3(0,.30,i?.72:-.72);
      wheel.userData.frontWheel=Boolean(i);
      parent.add(wheel);
    }
    parent.remove(mesh);
  }
}
function vehicle(scene, kind, key) {
  if (kind === 'bike') splitMotorcycleWheels(scene);
  scene.updateMatrixWorld(true);
  const box = new Box3().setFromObject(scene), size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());
  const lengths = { jeep: 4, coupe: 4.5, bike: 2.1 };
  const sideways = size.x > size.z;
  const scale = lengths[kind] / Math.max(size.x, size.z);
  const correction = new Matrix4().makeRotationY(sideways ? -Math.PI / 2 : 0)
    .multiply(new Matrix4().makeScale(scale, scale, scale))
    .multiply(new Matrix4().makeTranslation(-center.x, -box.min.y, -center.z));
  const parts = meshes(scene);
  for (const part of parts) {
    const { mesh } = part;
    if (key === 'bmw-m4') {
      const material=mesh.material;
      const name=(material.name || '').toLowerCase();
      mesh.userData.privateCarSurface=true;
      mesh.userData.paintDecal=name.includes('livery');
      if(name.includes('windows')||name.includes('headlight')){
        material.color.setRGB(name.includes('windows')?.125:.19,.22,.29);
        material.roughness=.23;
        material.metalness=.12;
        material.transparent=false;
        material.opacity=1;
        material.alphaTest=0;
      }else if(name.includes('body')||name.includes('white')||name.includes('livery')){
        material.roughness=Math.max(.25,material.roughness);
        material.metalness=.17;
      }
    }
    if (mesh.userData.wheelPivot || /^wheel-(front|back)-(left|right)/.test(mesh.name)) {
      part.wheel = { pivot: mesh.userData.wheelPivot || new Vector3(),
        front: !!mesh.userData.frontWheel || mesh.name.startsWith('wheel-front') };
    }
  }
  return { scene, parts, correction };
}
function texture(gl, image) {
  let map = textures.get(gl);
  if (!map) textures.set(gl, map = new WeakMap());
  if (map.has(image)) return map.get(image);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const powerOfTwo = n => n > 0 && (n & (n - 1)) === 0;
  if (powerOfTwo(image.width) && powerOfTwo(image.height)) {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  } else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  map.set(image, tex);
  return tex;
}
function meshBuffer(gl, part) {
  const mesh = part.mesh, g = mesh.geometry;
  if (!g.attributes.normal) g.computeVertexNormals();
  const position = g.attributes.position, normal = g.attributes.normal;
  const uv = g.attributes.uv, color = g.attributes.color;
  let index = g.index?.array;
  if (index instanceof Uint32Array && !gl.getExtension('OES_element_index_uint')) {
    if (position.count > 65535) throw new Error('A mesh exceeds 16-bit WebGL index capacity');
    index = Uint16Array.from(index);
  }
  const b = gl.createBuffer(), elements = index && gl.createBuffer();
  const out = new Float32Array(position.count * 11);
  const mat = mesh.material;
  if (elements) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
  }
  for (let i = 0, o = 0; i < position.count; i++, o += 11) {
    out[o + 6] = color ? color.getX(i) : 1;
    out[o + 7] = color ? color.getY(i) : 1;
    out[o + 8] = color ? color.getZ(i) : 1;
    out[o + 9] = uv?.getX(i) || 0;
    out[o + 10] = uv?.getY(i) || 0;
  }
  const image = mat.map?.image;
  const value = { b, elements, n: index?.length ?? position.count, out, position, normal,
    elementType: index instanceof Uint32Array ? gl.UNSIGNED_INT : index instanceof Uint8Array ? gl.UNSIGNED_BYTE : gl.UNSIGNED_SHORT,
    tex: image ? texture(gl, image) : null, tint: mat.color?.toArray() || [1, 1, 1],
    privateCarSurface: !!mesh.userData.privateCarSurface, paintDecal: !!mesh.userData.paintDecal,
    roughness: mat.roughness ?? .78, metallic: mat.metalness ?? 0,
    alphaCutoff: mat.alphaTest || (mat.transparent ? .3 : 0), gloss: .05 + .55 * (1 - (mat.roughness ?? .8)),
  };
  part.contexts.set(gl, value);
  return value;
}
const morphDelta = new Vector3();
const p = new Vector3(), n = new Vector3(), direction = new Vector3();
const bone = new Matrix4(), inverse = new Matrix4();
function upload(gl, mesh, gpu) {
  const { out, position, normal } = gpu;
  const skin = mesh.isSkinnedMesh;
  const skeleton = mesh.skeleton;
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const morph = mesh.geometry.morphAttributes.position || [];
  const weights = mesh.morphTargetInfluences || [];
  const activeMorphs = morph.flatMap((attribute,i) => weights[i] > .001 ? [[attribute,weights[i]]] : []);
  let palette;
  if (skin) {
    skeleton.update();
    inverse.copy(mesh.bindMatrixInverse);
    palette = skeleton.bones.map((_, i) => new Matrix4().multiplyMatrices(inverse,
      bone.fromArray(skeleton.boneMatrices, i * 16)).multiply(mesh.bindMatrix).elements);
  }
  let sole=Infinity;
  const m=mesh.matrixWorld.elements;
  for (let i = 0, o = 0; i < position.count; i++, o += 11) {
    p.fromBufferAttribute(position, i);
    n.fromBufferAttribute(normal, i);
    for (const [attribute, strength] of activeMorphs) {
      morphDelta.fromBufferAttribute(attribute,i);
      if (!mesh.geometry.morphTargetsRelative) {
        morphDelta.x -= position.getX(i); morphDelta.y -= position.getY(i); morphDelta.z -= position.getZ(i);
      }
      p.addScaledVector(morphDelta,strength);
    }
    if (skin) {
      const x = p.x, y = p.y, z = p.z, nx = n.x, ny = n.y, nz = n.z;
      p.set(0, 0, 0); n.set(0, 0, 0);
      for (let j = 0; j < 4; j++) {
        const w = skinWeight.getComponent(i, j);
        if (!w) continue;
        const a = palette[skinIndex.getComponent(i,j)];
        p.x += w * (a[0]*x + a[4]*y + a[8]*z + a[12]);
        p.y += w * (a[1]*x + a[5]*y + a[9]*z + a[13]);
        p.z += w * (a[2]*x + a[6]*y + a[10]*z + a[14]);
        n.x += w * (a[0]*nx + a[4]*ny + a[8]*nz);
        n.y += w * (a[1]*nx + a[5]*ny + a[9]*nz);
        n.z += w * (a[2]*nx + a[6]*ny + a[10]*nz);
      }
      n.normalize();
    }
    if(skin)sole=Math.min(sole,m[1]*p.x+m[5]*p.y+m[9]*p.z+m[13]);
    p.toArray(out, o); n.toArray(out, o + 3);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.b);
  gl.bufferData(gl.ARRAY_BUFFER, out, skin ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
  gpu.sole=sole;
}
const xAxis = new Vector3(1, 0, 0), zAxis = new Vector3(0, 0, 1);
const axis = new Vector3(), target = new Vector3(), joint = new Vector3();
const world = new Quaternion(), rotation = new Quaternion();
function aim(node, child, point, strength) {
  node.getWorldPosition(joint);
  child.getWorldPosition(direction).sub(joint).normalize();
  axis.copy(point).sub(joint).normalize();
  rotation.setFromUnitVectors(direction, axis);
  node.parent.getWorldQuaternion(world);
  rotation.premultiply(world.clone().invert()).multiply(world).multiply(node.quaternion);
  node.quaternion.slerp(rotation, strength);
  node.updateWorldMatrix(false, true);
}
function pose(model, who, c, state, stamp) {
  const { vrm, actions, mixer } = model;
  const kind = c.pose?.k, time = state.t, moving = c.spd > .15;
  const data=c.pose?.data||{};
  const seated=['sit','carP','glide','raftRow'].includes(kind);
  const driver=['carD','bike','pedal'].includes(kind);
  const transition = c.vehicleEnter != null && time-c.vehicleEnter < .72 &&
    !['carD','carP','bike','pillion','pedal','carrier'].includes(kind);
  const clip = transition ? 'Sitting_Enter' : kind === 'vehicleExit' ? 'Sitting_Exit' : kind === 'dance' ? 'Dance_Loop' :
    seated ? 'Sitting_Idle_Loop' :
    ['carD', 'carP', 'bike', 'pillion', 'ride', 'pedal'].includes(kind) ? 'Driving_Loop' :
    (!c.ground||kind==='bungeeHang') ? 'Jump_Loop' : c.crouch ? (moving ? 'Crouch_Fwd_Loop' : 'Crouch_Idle_Loop') :
    c.spd > 5 ? 'Sprint_Loop' : c.spd > 2.5 ? 'Jog_Fwd_Loop' : moving ? 'Walk_Loop' : 'Idle_Loop';
  const dt = model.stamp < 0 ? 0 : Math.max(0, Math.min(.1, (stamp - model.stamp) / 30));
  for (const [node, q] of model.proceduralRest || []) node.quaternion.copy(q);
  model.proceduralRest = [];
  const action = actions.get(clip);
  if (action && action !== model.action) {
    action.reset().setEffectiveWeight(1).play();
    if (model.action) action.fadeIn(.16);
    if (transition || kind === 'vehicleExit') action.setLoop(LoopOnce,1).clampWhenFinished = true;
    model.action?.fadeOut(.16);
    model.action = action;
  }
  mixer.update(dt);
  vrm.scene.updateMatrixWorld(true);
  const get = name => vrm.humanoid.getNormalizedBoneNode(name);
  const remember = node => model.proceduralRest.push([node, node.quaternion.clone()]);
  const hold = state.hand && !kind;
  const face = kind === 'hug' || kind === 'kiss';
  const partner = state.ch[who === 'Komal' ? 'Cheeku' : 'Komal'];
  const dx = partner.x - c.x, dz = partner.z - c.z;
  const sine = Math.sin(c.yaw), cosine = Math.cos(c.yaw);
  const localX = dx * cosine - dz * sine;
  const localZ = dx * sine + dz * cosine;
  const blend = kind ? Math.min(1, c.pose.t * 5, Math.max(0, (c.pose.dur - c.pose.t) * 5)) : 1;
  for (const side of ['left', 'right']) {
    const sign = side === 'left' ? 1 : -1;
    const arm = get(side + 'UpperArm'), elbow = get(side + 'LowerArm'), hand = get(side + 'Hand');
    if (!arm || !elbow || !hand) continue;
    const waving = kind === 'wave' && side === 'right';
    const reaching = hold && Math.sign(localX) === sign;
    const harness=kind==='glide',rowing=kind==='raftRow';
    if (!waving && !reaching && !face && !driver && !harness && !rowing && kind !== 'heart') continue;
    remember(arm); remember(elbow);
    arm.getWorldPosition(target);
    target.x = reaching ? Math.max(-.48, Math.min(.48, localX * .5)) : sign * (waving ? .44 : .18);
    target.y = reaching ? Math.min(c.y,partner.y) - c.y + .93 - (model.floor||0)
      : target.y + (waving ? .28 + Math.sin(time * 14) * .05 : kind === 'heart' ? -.08 : -.16);
    target.z = waving ? .13 : reaching ? localZ*.5+.13 : .35;
    if(driver){
      target.x=sign*.18+(data.steer||0)*.07;
      target.y-=.22+sign*(data.steer||0)*.23;
      target.z=kind==='carD'?.47:.56;
    }else if(harness){
      target.x=sign*.23;target.y+=.14;target.z=.21;
    }else if(rowing){
      const side=data.side||1,stroke=data.stroke||0;
      target.x=side*(sign===side?.47:.19);target.y+=sign===side?-.18:.08;
      target.z=.27+Math.sin(stroke)*.17;
    }
    for (let pass = 0; pass < 3; pass++) {
      aim(arm, hand, target, blend * .65);
      aim(elbow, hand, target, blend * .75);
    }
  }
  if (face) {
    const bone = get('head');
    if (bone) {
      remember(bone);
      bone.quaternion.multiply(new Quaternion().setFromAxisAngle(xAxis, (kind === 'kiss' ? .22 : .12) * blend));
      bone.quaternion.multiply(new Quaternion().setFromAxisAngle(zAxis, (who === 'Komal' ? .12 : -.12) * blend));
    }
  }
  if(kind==='pedal'){
    for(const [side,angle] of [['left',0],['right',Math.PI]]){
      const thigh=get(side+'UpperLeg'),calf=get(side+'LowerLeg'),foot=get(side+'Foot');
      if(!thigh||!calf||!foot)continue;
      remember(thigh);remember(calf);
      const phase=(data.pedal||0)+angle,base=thigh.getWorldPosition(new Vector3());
      const pedal=base.clone().add(new Vector3(0,-.53+Math.sin(phase)*.14,.23+Math.cos(phase)*.14));
      aim(thigh,foot,pedal,.62);aim(calf,foot,pedal,.80);
    }
  }
  const blink = Math.max(0, 1 - Math.abs((time + (who === 'Komal' ? 1.8 : 0)) % 4.1 - 3.8) * 17);
  vrm.expressionManager?.setValue('blink', kind === 'kiss' ? Math.max(blink, blend * .8) : blink);
  vrm.expressionManager?.setValue('happy', face || hold ? .45 : .12);
  vrm.expressionManager?.setValue('ou', kind === 'kiss' ? blend*.12 : 0);
  vrm.update(dt);
  vrm.scene.updateMatrixWorld(true);
  model.planted=c.ground&&!transition&&!seated&&!['carD','bike','pillion','ride','pedal','carrier','bungeeHang','vehicleExit'].includes(kind);
  const hips=get('hips');
  model.seatOffset=Number.isFinite(data.hipY)&&hips?data.hipY-c.y-hips.getWorldPosition(new Vector3()).y:0;
  if(!model.planted)model.floor=0;
  model.stamp = stamp;
}
function drawParts(gl, draw, model, basis, stamp, vehicle) {
  const buffers=model.parts.map(part=>{
    const gpu=part.contexts.get(gl)||meshBuffer(gl,part);
    if (gpu.stamp === undefined || part.mesh.isSkinnedMesh && gpu.stamp !== stamp) {
      upload(gl, part.mesh, gpu);
      gpu.stamp = stamp;
    }
    return gpu;
  });
  const root=new Matrix4().fromArray(basis);
  if(model.seatOffset)root.elements[13]+=model.seatOffset;
  if(model.planted){
    const sole=Math.min(...buffers.map(gpu=>gpu.sole));
    if(Number.isFinite(sole)){
      model.floor=Math.max(-.75,Math.min(.45,.013-sole));
      root.elements[13]+=model.floor;
    }
  }
  for(const [i,part] of model.parts.entries()){
    const gpu=buffers[i];
    const matrix=root.clone().multiply(part.mesh.matrixWorld);
    if (vehicle && part.wheel) {
      const { pivot, front } = part.wheel;
      matrix.multiply(new Matrix4().makeTranslation(pivot.x,pivot.y,pivot.z));
      if (front) matrix.multiply(new Matrix4().makeRotationY(vehicle.steer||0));
      matrix.multiply(new Matrix4().makeRotationX(vehicle.wh||0))
        .multiply(new Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z));
    }
    draw(gpu, matrix.elements, gpu.tint, 0, null, gpu.gloss);
  }
}
function drawAvatar(gl, draw, who, c, state, matrix) {
  start();
  const model = assets.get(who);
  if (!model) return false;
  const stamp = Math.floor(state.t * 30);
  if (stamp !== model.stamp || state !== model.state || model.poseKey !== c.pose?.k) {
    if (model.state !== state) { model.stamp = -1; for (const part of model.parts) { const gpu = part.contexts.get(gl); if (gpu) gpu.stamp = undefined; } }
    pose(model, who, c, state, stamp);
    model.state = state;
    model.poseKey = c.pose?.k;
  }
  drawParts(gl, draw, model, matrix, stamp);
  return true;
}
const privatePlates=new WeakMap();
function privatePlate(gl){
  if(privatePlates.has(gl))return privatePlates.get(gl);
  const canvas=document.createElement('canvas');
  canvas.width=512;canvas.height=128;
  const ink=canvas.getContext('2d');
  ink.fillStyle='#e8e9df';ink.fillRect(0,0,512,128);
  ink.strokeStyle='#242b30';ink.lineWidth=7;ink.strokeRect(5,5,502,118);
  ink.fillStyle='#203d66';ink.fillRect(16,16,42,96);
  ink.fillStyle='#f5f5f0';ink.font='bold 19px system-ui';ink.textAlign='center';ink.fillText('IND',37,75);
  ink.fillStyle='#101619';ink.font='700 61px Arial, sans-serif';ink.textBaseline='middle';
  ink.fillText('HR 26 26 25',280,65,425);
  const verts=[],points=[[-.295,-.068,0,1],[.295,-.068,1,1],[.295,.068,1,0],[-.295,.068,0,0]];
  for(const i of [0,1,2,0,2,3]){
    const [x,y,u,v]=points[i];verts.push(x,y,0,0,0,1,1,1,1,u,v);
  }
  const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(verts),gl.STATIC_DRAW);
  const mesh={b,n:6,tex:texture(gl,canvas),alphaCutoff:0,privateCarSurface:true};
  privatePlates.set(gl,mesh);
  return mesh;
}
function drawVehicle(gl, draw, v, basis) {
  const key = variants[v.variant] === v.type ? v.variant : v.type;
  loadVehicle(key,v.type);
  const model = assets.get(key);
  if (!model) return;
  const root=new Matrix4().fromArray(basis);
  drawParts(gl, draw, model, root.clone().multiply(model.correction).elements, 0, v);
  if(v.privateM4&&key==='bmw-m4'){
    const plaque=privatePlate(gl);
    draw(plaque,root.clone().multiply(new Matrix4().makeTranslation(0,.48,2.27)).elements,[1,1,1],.25);
    draw(plaque,root.clone().multiply(new Matrix4().makeTranslation(0,.72,-2.27)).multiply(new Matrix4().makeRotationY(Math.PI)).elements,[1,1,1],.25);
  }
  return true;
}
/* Himachal forest batches. Uses Three.js geometry and instance transforms with the
   game's existing depth, lighting and fog pass so scenery and players share depth. */
function createHimachalForest(gl) {
  const instancing = gl.getExtension("ANGLE_instanced_arrays");
  if (!instancing) return null;

  const templates = new Map();
  const buckets = new Map();
  const transform = new Matrix4();
  let batches = [];

  function dispose() {
    for (const batch of batches) {
      gl.deleteBuffer(batch.offsets);
      batch.instances.dispose();
    }
    for (const template of templates.values()) {
      if (template.mesh) gl.deleteBuffer(template.mesh.b);
      template.geometry.dispose();
    }
    batches = [];
    templates.clear();
    buckets.clear();
  }

  function add(type, x, y, z, scale, vertices) {
    if (!templates.has(type)) {
      const local = Float32Array.from(vertices);
      for (let i = 0; i < local.length; i += 11) {
        local[i] = (local[i] - x) / scale;
        local[i + 1] = (local[i + 1] - y) / scale;
        local[i + 2] = (local[i + 2] - z) / scale;
      }
      const geometry = new BufferGeometry();
      const interleaved = local;
      geometry.setAttribute("position", new BufferAttribute(Float32Array.from(
        {length: local.length / 11 * 3},
        (_, i) => local[Math.floor(i / 3) * 11 + i % 3]
      ), 3));
      templates.set(type, {geometry, interleaved});
    }
    const gx = Math.floor(x / 64), gz = Math.floor(z / 64);
    const key = type + ":" + gx + ":" + gz;
    if (!buckets.has(key)) buckets.set(key, {type, gx, gz, points: []});
    buckets.get(key).points.push([x, y, z, scale]);
  }

  function upload(makeMesh) {
    for (const {type, gx, gz, points} of buckets.values()) {
      const template = templates.get(type);
      const {geometry, interleaved} = template;
      template.mesh ||= makeMesh(interleaved);
      const instances = new InstancedMesh(geometry, undefined, points.length);
      const offsets = gl.createBuffer();
      const packed = new Float32Array(points.length * 4);
      points.forEach(([x, y, z, scale], index) => {
        transform.makeScale(scale, scale, scale).setPosition(x, y, z);
        instances.setMatrixAt(index, transform);
        const m = instances.instanceMatrix.array;
        const i = index * 16;
        packed.set([m[i + 12], m[i + 13], m[i + 14], m[i]], index * 4);
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, offsets);
      gl.bufferData(gl.ARRAY_BUFFER, packed, gl.STATIC_DRAW);
      batches.push({mesh: template.mesh, offsets, instances, x: gx * 64 + 32, z: gz * 64 + 32});
    }
    buckets.clear();
  }

  function draw(program, bind, x, z, distance, shadow = false) {
    const location = program.a("instanceTransform");
    if (location < 0) return;
    gl.enableVertexAttribArray(location);
    instancing.vertexAttribDivisorANGLE(location, 1);
    try {
      for (const batch of batches) {
        if (Math.hypot(batch.x - x, batch.z - z) > distance + 49) continue;
        bind(program, batch.mesh, shadow);
        gl.bindBuffer(gl.ARRAY_BUFFER, batch.offsets);
        gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 16, 0);
        instancing.drawArraysInstancedANGLE(gl.TRIANGLES, 0, batch.mesh.n, batch.instances.count);
      }
    } finally {
      instancing.vertexAttribDivisorANGLE(location, 0);
      gl.disableVertexAttribArray(location);
      gl.vertexAttrib4f(location, 0, 0, 0, 1);
    }
  }

  return {add, upload, draw, dispose, has: type => templates.has(type)};
}

/* An oblique, height-sampled map drawn at the display resolution. */
function drawReliefMap(canvas, data, view) {
  const context = canvas.getContext("2d");
  const width = canvas.width, height = canvas.height;
  const {x, z, range, compact} = view;
  const scale = Math.min(width, height) / (2 * range);
  const pitch = compact ? .83 : .8;
  const baseline = data.height(x, z);
  const project = (wx, wz, elevation = data.height(wx, wz)) => [
    width / 2 + (wx - x) * scale,
    height / 2 + (wz - z) * scale * pitch - Math.max(-range*.55,Math.min(range*.55,elevation-baseline)) * scale * .33
  ];
  const polygon = (points, fill, stroke) => {
    context.beginPath();
    points.forEach(([px, py], i) => i ? context.lineTo(px, py) : context.moveTo(px, py));
    context.closePath();
    if (fill) {context.fillStyle = fill;context.fill();}
    if (stroke) {context.strokeStyle = stroke;context.stroke();}
  };

  context.clearRect(0, 0, width, height);
  context.save();
  if (compact) {
    context.beginPath();
    context.arc(width / 2, height / 2, width / 2 - 2, 0, Math.PI * 2);
    context.clip();
  }
  context.fillStyle = "#1b2c35";
  context.fillRect(0, 0, width, height);
  const columns = compact ? 14 : 32;
  const step = Math.max(3, 2.65 * Math.max(width, height) / scale / 2 / columns);
  const halfX = Math.ceil(width / scale / step / 2) + 1;
  const halfZ = Math.ceil(height / scale / pitch / step / 2) + 3;
  const startX = Math.floor(x / step) * step;
  const startZ = Math.floor(z / step) * step;
  const grid = [];
  for (let j = -halfZ; j <= halfZ; j++) {
    const row = [];
    for (let i = -halfX; i <= halfX; i++) {
      const wx = startX + i * step, wz = startZ + j * step;
      const e = data.height(wx, wz);
      row.push({e, p:project(wx, wz, e)});
    }
    grid.push(row);
  }
  context.lineWidth = compact ? 1 : 1.2;
  for (let j = 0; j + 1 < grid.length; j++) {
    for (let i = 0; i + 1 < grid[j].length; i++) {
      const a = grid[j][i], b = grid[j][i + 1], c = grid[j + 1][i + 1], d = grid[j + 1][i];
      const elev = (a.e + b.e + c.e + d.e) / 4;
      const slope = Math.max(-12, Math.min(14, (a.e - c.e) / step * 12));
      const snow = Math.max(0, Math.min(38, (elev - baseline - 6) * 1.6)) + data.snow * 8;
      const light = Math.round(30 + slope + snow);
      const contour = Math.floor(Math.min(a.e,b.e,c.e,d.e)/6)!==Math.floor(Math.max(a.e,b.e,c.e,d.e)/6);
      const color = "hsl(" + (156 + snow * 1.2) + " 22% " + light + "%)";
      polygon([a.p,b.p,c.p,d.p], color, color);
      if (contour) polygon([a.p,b.p,c.p,d.p], null, "#b7d2c326");
    }
  }

  const road = data.road;
  context.lineCap = context.lineJoin = "round";
  context.beginPath();
  road.forEach(([wx,wz],i)=>{
    const spot = project(wx,wz,data.height(wx,wz)+.45);
    if(i===0)context.moveTo(...spot);else context.lineTo(...spot);
  });
  context.strokeStyle = "#172325";
  context.lineWidth = compact ? 14 : Math.max(7, scale * 6);
  context.stroke();
  context.strokeStyle = "#ecd8ac";
  context.lineWidth *= .61;
  context.stroke();
  context.strokeStyle = "#ffefcf";
  context.lineWidth = compact ? 1 : 1.6;
  context.setLineDash([4,5]);context.stroke();context.setLineDash([]);

  if (data.route) {
    const trace = (points, color, size, dash = []) => {
      context.beginPath();
      points.forEach(([x, z], i) => {
        const p = project(x, z, data.height(x, z) + .63);
        if (i) context.lineTo(...p); else context.moveTo(...p);
      });
      context.strokeStyle = color;
      context.lineWidth = size;
      context.setLineDash(dash);
      context.stroke();
      context.setLineDash([]);
    };
    trace(data.route.road, "#2e153d", compact ? 10 : 12);
    trace(data.route.road, "#e38cff", compact ? 5.5 : 7);
    trace(data.route.approach, "#f8c9ff", 3, [3, 4]);
    trace(data.route.finish, "#f8c9ff", 3, [3, 4]);
  }

  const hits = [], labels = [];
  const markers = [...data.markers].sort((a,b)=>Number(b.kind==="Waypoint")-Number(a.kind==="Waypoint"));
  for(const marker of markers){
    const [px,py] = project(marker.x,marker.z);
    if(px<8||px>width-8||py<8||py>height-8)continue;
    const size = compact ? 4 : Math.max(8,Math.min(16,scale*3.5));
    const isBuilding = marker.kind==="Home"||marker.kind==="Hotel"||marker.kind==="Café";
    if(isBuilding){
      polygon([[px-size,py],[px,py-size*.5],[px+size,py],[px,py+size*.55]],"#15222290");
      polygon([[px-size,py-size*.6],[px,py-size*.08],[px,py+size*.45],[px-size,py]],"#986747");
      polygon([[px,py-size*.08],[px+size,py-size*.6],[px+size,py],[px,py+size*.45]],"#714d3b");
      polygon([[px-size,py-size*.6],[px,py-size*1.4],[px+size,py-size*.6],[px,py-size*.08]],marker.color);
    }else{
      context.fillStyle=marker.color;context.beginPath();context.arc(px,py,size*.65,0,Math.PI*2);context.fill();
    }
    if(!compact){
      hits.push({marker,x:px,y:py});
      if(range<95||marker.id===data.selected){
        context.font="600 "+Math.max(12,Math.round(width/47))+"px system-ui";
        context.textAlign="center";context.lineWidth=3;
        const half = context.measureText(marker.name).width / 2 + 3;
        const y = py + size + 13;
        if(!labels.some(label=>Math.abs(label.x-px)<label.half+half&&Math.abs(label.y-y)<22)){
          labels.push({x:px,y,half});
          context.strokeStyle="#182327";context.fillStyle="#fff4df";
          context.strokeText(marker.name,px,y);
          context.fillText(marker.name,px,y);
        }
      }
    }
  }
  for(const player of data.players){
    const p=project(player.x,player.z,data.height(player.x,player.z)+.6);
    const dx=p[0]-width/2,dz=p[1]-height/2;
    const limit=compact?Math.min(1,(width/2-13)/(Math.hypot(dx,dz)||1)):1;
    context.save();context.translate(width/2+dx*limit,height/2+dz*limit);context.rotate(-player.yaw);
    polygon([[0,9],[-6,-6],[0,-3],[6,-6]],player.color,"#17252b");context.restore();
  }
  context.textAlign="center";context.font="700 13px system-ui";
  context.fillStyle="#eff9f1";context.fillText("N",width/2,compact?19:23);
  context.restore();
  if(compact){
    context.beginPath();context.arc(width/2,height/2,width/2-2,0,Math.PI*2);
    context.strokeStyle="#d6e8d8";context.lineWidth=3;context.stroke();
  }
  return {hits, scale, pitch};
}

const crowdTemplates = new Map();
const crowdActors = new Map();
let crowdLoading;
function startCrowd() {
  if (crowdLoading) return crowdLoading;
  crowdLoading = Promise.all(['casual-walker', 'dog-walker', 'hiker'].flatMap(style => [0, 1].map(async lod => {
    const key = style + '-' + lod;
    try {
      crowdTemplates.set(key, await load('npc-' + key + '.glb'));
      return true;
    } catch (error) {
      console.warn('Chinu NPC model', key, error);
      return false;
    }
  }))).then(results => results.every(Boolean));
  return crowdLoading;
}
function releaseCrowdActor(gl, actor) {
  actor.mixer.stopAllAction();
  actor.mixer.uncacheRoot(actor.scene);
  for (const part of actor.parts) {
    const buffer = part.contexts.get(gl);
    if (buffer) {
      gl.deleteBuffer(buffer.b);
      if (buffer.elements) gl.deleteBuffer(buffer.elements);
    }
  }
}
function clearCrowd(gl) {
  for (const actor of crowdActors.values()) releaseCrowdActor(gl, actor);
  crowdActors.clear();
}
function drawNpc(gl, draw, npc, time, distance, matrix) {
  startCrowd();
  const style = npc.look.f ? 'hiker' : npc.type === 'uncle' || npc.still ? 'dog-walker' : 'casual-walker';
  const detail = distance < 12 ? 0 : 1;
  const key = style + '-' + detail;
  const source = crowdTemplates.get(key);
  if (!source) return false;
  let actor = crowdActors.get(npc);
  if (actor?.key !== key) {
    if (actor) releaseCrowdActor(gl, actor);
    const scene = cloneSkeleton(source.scene);
    const mixer = new AnimationMixer(scene);
    actor = {key, scene, mixer, parts: meshes(scene), stamp: -1,
      actions: new Map(source.animations.map(clip => [clip.name.toLowerCase(), mixer.clipAction(clip)]))};
    actor.legs = ['L', 'R'].map(side => ['thigh_', 'calf_', 'foot_'].map(name => scene.getObjectByName(name + side)));
    crowdActors.set(npc, actor);
  }
  const stamp = Math.floor(time * (detail ? 12 : 24));
  if (actor.stamp !== stamp) {
    for (const [joint, rotation] of actor.seatedRest || []) joint.quaternion.copy(rotation);
    actor.seatedRest = [];
    const motion = npc.wave > 0 ? 'wave' : npc.spd > .12 ? 'walk' : npc.convo ? 'look_around' : 'idle';
    const action = actor.actions.get(motion) || actor.actions.get('idle');
    if (action && actor.action !== action) {
      action.reset().setEffectiveWeight(1).play();
      action.timeScale = motion === 'walk' ? Math.max(.6, Math.min(1.5, npc.spd / 1.2)) : 1;
      if (actor.action) {actor.action.fadeOut(.2);action.fadeIn(.2);}
      actor.action = action;
    }
    actor.mixer.update(actor.time == null ? 0 : Math.max(0, Math.min(.12, time - actor.time)));
    actor.scene.updateMatrixWorld(true);
    if (npc.sit) {
      for (const [thigh, calf, foot] of actor.legs) {
        if (!thigh || !calf || !foot) continue;
        actor.seatedRest.push([thigh, thigh.quaternion.clone()], [calf, calf.quaternion.clone()]);
        const knee = thigh.getWorldPosition(new Vector3()).add(new Vector3(0, -.08, .45));
        aim(thigh, calf, knee, 1);
        const heel = calf.getWorldPosition(new Vector3()).add(new Vector3(0, -.43, .025));
        aim(calf, foot, heel, 1);
      }
      actor.scene.updateMatrixWorld(true);
    }
    actor.time = time;
    actor.stamp = stamp;
  }
  drawParts(gl, draw, actor, matrix, stamp);
  return true;
}
const exteriors = new Map();
let exteriorLoad;
function startExteriors() {
  if (exteriorLoad) return exteriorLoad;
  exteriorLoad = Promise.all(['village-house','ski-lodge'].map(async kind => {
    try {
      const {scene} = await load('world-' + kind + '.glb');
      scene.updateMatrixWorld(true);
      const box = new Box3().setFromObject(scene);
      const center = box.getCenter(new Vector3()), size = box.getSize(new Vector3());
      if (![size.x,size.y,size.z].every(n => Number.isFinite(n) && n > 0)) return false;
      const parts = meshes(scene);
      exteriors.set(kind,{parts,center,size,ground:box.min.y});
      return parts.length>0;
    } catch (error) {
      console.warn('Chinu building model',kind,error);
      return false;
    }
  })).then(results=>results.every(Boolean));
  return exteriorLoad;
}
function hasExterior(kind) { return exteriors.has(kind); }
function drawExterior(gl, draw, building, basis){
  const model = exteriors.get(building.kind);
  if (!model) return false;
  const scaleX=building.w/model.size.x,scaleY=building.h/model.size.y,scaleZ=building.d/model.size.z;
  const matrix=new Matrix4().fromArray(basis).scale(new Vector3(scaleX,scaleY,scaleZ));
  matrix.multiply(new Matrix4().makeTranslation(-model.center.x,-model.ground,-model.center.z));
  drawParts(gl,draw,model,matrix.elements,0);
  return true;
}
const activityMeshes = new Map();
let activityReady;
function startActivities() {
  activityReady ??= Promise.all(['paraglider','whitewater-raft'].map(async key => {
    try {
      const {scene} = await load(key + '.glb');
      scene.updateMatrixWorld(true);
      const box = new Box3().setFromObject(scene), center = box.getCenter(new Vector3());
      const parts = meshes(scene);
      if (!parts.length || box.isEmpty()) return false;
      const offset = new Matrix4().makeTranslation(-center.x, -box.min.y, -center.z);
      activityMeshes.set(key, {parts, offset});
      return true;
    } catch (error) {
      console.warn('Chinu activity model', key, error);
      return false;
    }
  })).then(results => results.every(Boolean));
  return activityReady;
}
function drawActivity(gl, draw, key, basis) {
  const model = activityMeshes.get(key);
  if (!model) { startActivities(); return false; }
  const transform = new Matrix4().fromArray(basis).multiply(model.offset);
  drawParts(gl, draw, model, transform.elements, 0);
  return true;
}
window.ChinuRealistic = { start, drawAvatar, drawVehicle, vehicleFiles, startPrivateCar: () => loadVehicle('bmw-m4','coupe'), createForest: createHimachalForest, drawReliefMap, startCrowd, drawNpc, clearCrowd, startExteriors, hasExterior, drawExterior, startActivities, drawActivity };
