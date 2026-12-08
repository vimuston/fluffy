// Green valley under the cloud, opening out to the sea in the distance.
import * as THREE from 'three';
import { fbm3 } from './noise.js';

const S2 = Math.SQRT1_2;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// The valley runs from behind the cloud toward the sea, in the direction the default camera looks.
export const SEA_DIR = new THREE.Vector2(-S2, -S2);

export function makeTerrainHeight(groundY) {
  const seaY = groundY - 1.2;
  const fn = (x, z) => {
    const u = -(x + z) * S2;        // along the valley, + toward the sea
    const v = (x - z) * S2;         // across the valley
    const lat = v + Math.sin(u * 0.025) * 12 + Math.sin(u * 0.061 + 1.3) * 4;
    const n = fbm3(x * 0.02, 0.5, z * 0.02, 4, 77);
    const fine = fbm3(x * 0.09, 2.5, z * 0.09, 2, 91);
    let h = smooth(22, 85, Math.abs(lat)) * (5 + 12 * n);   // valley walls
    h += smooth(-50, -170, u) * (6 + 10 * n);               // hills closing the valley's head
    h += (fine - 0.5) * 1.6 + (n - 0.5) * 3;
    // coastline: land falls away into the sea
    const coast = 105 + (n - 0.5) * 60;
    h = h * (1 - smooth(coast - 40, coast, u)) - smooth(coast - 12, coast + 25, u) * 6;
    return groundY + h;
  };
  return { height: fn, seaY };
}

export function createTerrain(scene, groundY, uniforms, vert, frag, oceanFrag) {
  const { height, seaY } = makeTerrainHeight(groundY);
  const size = 520, seg = 220;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg).rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const land = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    vertexShader: vert, fragmentShader: frag,
    uniforms: { ...uniforms, uSea: { value: seaY } },
  }));
  scene.add(land);

  const ocean = new THREE.Mesh(
    new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2),
    new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: oceanFrag, uniforms: { ...uniforms, uSea: { value: seaY } } }),
  );
  ocean.position.y = seaY;
  scene.add(ocean);
  return { land, ocean, height: (x, z) => Math.max(seaY, height(x, z)) };
}
