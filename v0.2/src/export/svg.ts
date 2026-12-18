import * as THREE from 'three';
import type { SpiralParams } from '../utils/types';

// Export an SVG that matches the current on‑screen view, including occlusion from
// the thick wall geometry (using a depth‑sorted painter approach like v0.1).
export async function exportScreenProjectionSVG(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  params: SpiralParams,
  meshGroup: THREE.Group
): Promise<void> {
  // Make sure everything is rendered and matrices are up to date
  renderer.render(scene, camera);

  camera.updateMatrixWorld();
  if (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera) {
    camera.updateProjectionMatrix();
  }
  meshGroup.updateMatrixWorld(true);

  const width = renderer.domElement.width;
  const height = renderer.domElement.height;

  // Project a 3D point into 2D screen space, returning depth for sorting
  function project3DTo2D(point: THREE.Vector3): { x: number; y: number; z: number } {
    const vector = point.clone();
    vector.project(camera);
    const x = (vector.x + 1) / 2 * width;
    const y = (-vector.y + 1) / 2 * height;
    return { x, y, z: -vector.z };
  }

  interface Element {
    type: 'triangle' | 'line';
    depth: number;
    p1: { x: number; y: number; z: number };
    p2: { x: number; y: number; z: number };
    p3?: { x: number; y: number; z: number };
    color?: string;
    opacity?: number;
    lineWidth?: number;
  }

  const elements: Element[] = [];

  // 1. Collect occluding triangles from the hidden depth mesh (MeshBasicMaterial with colorWrite=false)
  meshGroup.traverse((child) => {
    if (
      child instanceof THREE.Mesh &&
      child.material instanceof THREE.MeshBasicMaterial &&
      child.material.colorWrite === false
    ) {
      const geometry = child.geometry;
      const index = geometry.index;
      const positions = geometry.attributes.position;

      if (!index) return;

      for (let i = 0; i < index.count; i += 3) {
        const v1 = new THREE.Vector3(
          positions.getX(index.getX(i)),
          positions.getY(index.getX(i)),
          positions.getZ(index.getX(i))
        ).applyMatrix4(child.matrixWorld);

        const v2 = new THREE.Vector3(
          positions.getX(index.getX(i + 1)),
          positions.getY(index.getX(i + 1)),
          positions.getZ(index.getX(i + 1))
        ).applyMatrix4(child.matrixWorld);

        const v3 = new THREE.Vector3(
          positions.getX(index.getX(i + 2)),
          positions.getY(index.getX(i + 2)),
          positions.getZ(index.getX(i + 2))
        ).applyMatrix4(child.matrixWorld);

        const p1 = project3DTo2D(v1);
        const p2 = project3DTo2D(v2);
        const p3 = project3DTo2D(v3);

        const avgZ = (p1.z + p2.z + p3.z) / 3;

        elements.push({
          type: 'triangle',
          depth: avgZ,
          p1,
          p2,
          p3,
        });
      }
    }
  });

  // 2. Collect line segments from visible wireframe lines, respecting inner/outer visibility
  meshGroup.traverse((child) => {
    if (!(child instanceof THREE.Line)) return;
    if (!child.visible) return;

    const positions = child.geometry.attributes.position;
    const points: THREE.Vector3[] = [];

    for (let i = 0; i < positions.count; i++) {
      const point = new THREE.Vector3(
        positions.getX(i),
        positions.getY(i),
        positions.getZ(i)
      );
      point.applyMatrix4(child.matrixWorld);
      points.push(point);
    }

    const material = child.material as THREE.LineBasicMaterial;
    const color = material.color.getStyle();
    const opacity = material.opacity !== undefined ? material.opacity : 1.0;

    // Skip inner lines entirely if inner surface is hidden in the UI
    const innerColor = new THREE.Color(params.innerColor);
    const lineColor = material.color;
    if (lineColor.getHex() === innerColor.getHex() && !params.showInnerSurface) {
      return;
    }

    const lineWidth = params.lineWidth || 1;
    const projectedPoints = points.map((p) => project3DTo2D(p));

    for (let i = 0; i < projectedPoints.length - 1; i++) {
      const p1 = projectedPoints[i];
      const p2 = projectedPoints[i + 1];
      const avgZ = (p1.z + p2.z) / 2;

      elements.push({
        type: 'line',
        depth: avgZ,
        p1,
        p2,
        color,
        opacity,
        lineWidth,
      });
    }
  });

  // 3. Sort all elements back‑to‑front so SVG z‑order matches the 3D view
  elements.sort((a, b) => a.depth - b.depth);

  // 4. Build SVG markup
  let svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
<rect width="100%" height="100%" fill="${params.backgroundColor}"/>
<g id="mesh">
`;

  elements.forEach((element) => {
    if (element.type === 'triangle' && element.p3) {
      // Occlusion triangles are filled with the background color to hide lines behind
      svg += `<polygon points="${element.p1.x.toFixed(2)},${element.p1.y.toFixed(2)} ${element.p2.x.toFixed(2)},${element.p2.y.toFixed(2)} ${element.p3.x.toFixed(2)},${element.p3.y.toFixed(2)}" fill="${params.backgroundColor}"/>\n`;
    } else if (element.type === 'line') {
      svg += `<line x1="${element.p1.x.toFixed(2)}" y1="${element.p1.y.toFixed(2)}" x2="${element.p2.x.toFixed(2)}" y2="${element.p2.y.toFixed(2)}" stroke="${element.color}" stroke-width="${element.lineWidth}" stroke-opacity="${element.opacity}" stroke-linecap="round" stroke-linejoin="round"/>\n`;
    }
  });

  svg += `</g>
</svg>`;

  // 5. Trigger download
  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `spiral_view_${Date.now()}.svg`;
  a.click();
  URL.revokeObjectURL(url);
}





