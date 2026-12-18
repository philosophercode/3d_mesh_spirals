import * as THREE from 'three';
import type { SpiralParams } from '../utils/types';

interface Point2D {
  x: number;
  y: number;
  z?: number;
  ndcZ?: number;
  depthValue?: number;
}

interface LineSegment {
  p1: Point2D;
  p2: Point2D;
  depth: number;
  color: string;
  opacity: number;
  p1World: THREE.Vector3;
  p2World: THREE.Vector3;
}

// Project 3D point to 2D screen coordinates
function project3DTo2D(point: THREE.Vector3, camera: THREE.Camera, width: number, height: number): Point2D {
  const vector = point.clone();
  vector.project(camera);
  const x = (vector.x + 1) / 2 * width;
  const y = (-vector.y + 1) / 2 * height;
  const ndcZ = vector.z;
  const depthValue = (ndcZ + 1) * 0.5;
  return { x, y, z: -ndcZ, ndcZ, depthValue };
}

// Extract line segments from geometry with depth sorting (simpler approach)
function extractLineSegments(
  meshGroup: THREE.Group,
  camera: THREE.Camera,
  width: number,
  height: number,
  params: SpiralParams
): LineSegment[] {
  const segments: LineSegment[] = [];

  meshGroup.traverse((child) => {
    if (child instanceof THREE.Line) {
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

      // Filter lines based on rendering settings to match UI
      const material = child.material as THREE.LineBasicMaterial;
      const innerColor = new THREE.Color(params.innerColor);
      const lineColor = material.color;

      // Skip inner lines if inner surface is hidden
      if (lineColor.getHex() === innerColor.getHex() && !params.showInnerSurface) {
        return;
      }

      // Get color and opacity
      const color = material.color.getStyle();
      const opacity = material.opacity !== undefined ? material.opacity : 1.0;

      // Project all points to 2D
      const projectedPoints = points.map(p => project3DTo2D(p, camera, width, height));

      // Break into segments
      for (let i = 0; i < projectedPoints.length - 1; i++) {
        const p1 = projectedPoints[i];
        const p2 = projectedPoints[i + 1];
        const p1World = points[i].clone();
        const p2World = points[i + 1].clone();
        
        // Calculate depth (average z in view space - more negative = further away)
        const avgZ = ((p1.z || 0) + (p2.z || 0)) / 2;
        
        segments.push({
          p1,
          p2,
          depth: avgZ,
          color,
          opacity,
          p1World,
          p2World
        });
      }
    }
  });

  return segments;
}

// Convert segments directly to SVG paths (no path simplification, preserves all detail)
function segmentsToSVG(segments: LineSegment[], width: number, height: number, backgroundColor: string): string {
  let svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="${backgroundColor}"/>
`;

  // Render segments in depth order (already sorted)
  segments.forEach(seg => {
    const x1 = seg.p1.x.toFixed(2);
    const y1 = seg.p1.y.toFixed(2);
    const x2 = seg.p2.x.toFixed(2);
    const y2 = seg.p2.y.toFixed(2);
    
    svg += `  <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${seg.color}" stroke-width="1" stroke-opacity="${seg.opacity}" stroke-linecap="round"/>\n`;
  });

  svg += '</svg>';
  return svg;
}

const DEPTH_EPSILON = 0.003;
const SAMPLE_STEPS = 32;

function collectOccludingMeshes(meshGroup: THREE.Group): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  meshGroup.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      meshes.push(child);
    }
  });
  return meshes;
}

function createDepthBuffer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
  meshGroup: THREE.Group
): Float32Array | null {
  const occludingMeshes = collectOccludingMeshes(meshGroup);
  if (occludingMeshes.length === 0) {
    return null;
  }

  const hiddenLines: THREE.Line[] = [];
  meshGroup.traverse((child) => {
    if (child instanceof THREE.Line && child.visible) {
      hiddenLines.push(child);
      child.visible = false;
    }
  });

  const renderTarget = new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  renderTarget.texture.generateMipmaps = false;

  const depthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.BasicDepthPacking,
    side: THREE.DoubleSide,
  });

  const previousTarget = renderer.getRenderTarget();
  const previousOverride = scene.overrideMaterial;
  const previousClearColor = renderer.getClearColor(new THREE.Color());
  const previousClearAlpha = renderer.getClearAlpha();

  const pixelBuffer = new Uint8Array(width * height * 4);

  try {
    renderer.setRenderTarget(renderTarget);
    renderer.setClearColor(0xffffff, 1);
    renderer.clear(true, true, true);
    scene.overrideMaterial = depthMaterial;
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(renderTarget, 0, 0, width, height, pixelBuffer);
  } finally {
    scene.overrideMaterial = previousOverride;
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(previousClearColor, previousClearAlpha);
    hiddenLines.forEach(line => {
      line.visible = true;
    });
    depthMaterial.dispose();
    renderTarget.dispose();
  }

  const normalizedDepth = new Float32Array(width * height);
  for (let i = 0; i < normalizedDepth.length; i++) {
    normalizedDepth[i] = pixelBuffer[i * 4] / 255;
  }
  return normalizedDepth;
}

function getDepthValueAt(
  depthMap: Float32Array | null,
  width: number,
  height: number,
  x: number,
  y: number
): number | null {
  if (!depthMap) return null;
  if (x < 0 || x >= width || y < 0 || y >= height) {
    return null;
  }
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const flippedY = height - 1 - yi;
  const index = flippedY * width + xi;
  return depthMap[index];
}

function clipSegmentsWithDepth(
  segments: LineSegment[],
  depthMap: Float32Array | null,
  width: number,
  height: number,
  camera: THREE.Camera
): LineSegment[] {
  if (!depthMap) return segments;

  const clipped: LineSegment[] = [];
  const tempVec = new THREE.Vector3();

  segments.forEach(segment => {
    let previousPoint: { p: Point2D; world: THREE.Vector3 } | null = null;

    for (let i = 0; i <= SAMPLE_STEPS; i++) {
      const t = i / SAMPLE_STEPS;
      tempVec.copy(segment.p1World).lerp(segment.p2World, t);
      const projectedPoint = project3DTo2D(tempVec, camera, width, height);
      const depthValue = projectedPoint.depthValue ?? 1;
      const bufferDepth = getDepthValueAt(depthMap, width, height, projectedPoint.x, projectedPoint.y);

      const isVisible = bufferDepth === null || bufferDepth > 0.998 || depthValue <= bufferDepth + DEPTH_EPSILON;

      if (isVisible) {
        if (previousPoint) {
          clipped.push({
            p1: previousPoint.p,
            p2: projectedPoint,
            depth: ((previousPoint.p.z || 0) + (projectedPoint.z || 0)) / 2,
            color: segment.color,
            opacity: segment.opacity,
            p1World: previousPoint.world.clone(),
            p2World: tempVec.clone(),
          });
        }
        previousPoint = {
          p: projectedPoint,
          world: tempVec.clone(),
        };
      } else {
        previousPoint = null;
      }
    }
  });

  return clipped.length > 0 ? clipped : segments;
}

// Yield control to browser periodically
function yieldToBrowser(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

// Main export function (async to prevent freezing)
export async function exportScreenProjectionSVG(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  params: SpiralParams,
  meshGroup: THREE.Group
): Promise<void> {
  // Update camera and scene matrices
  camera.updateMatrixWorld();
  if (camera instanceof THREE.PerspectiveCamera || camera instanceof THREE.OrthographicCamera) {
    camera.updateProjectionMatrix();
  }

  meshGroup.updateMatrixWorld(true);

  const width = renderer.domElement.width;
  const height = renderer.domElement.height;

  // Render the scene to ensure it's up to date
  renderer.render(scene, camera);

  await yieldToBrowser();

  const needsOcclusionMap =
    params.renderStyle === 'Hidden-line' ||
    (params.renderStyle === 'Wireframe' && params.occludeInner);

  const depthMap = needsOcclusionMap
    ? createDepthBuffer(renderer, scene, camera, width, height, meshGroup)
    : null;

  // Re-render to restore original materials/visibility after depth pass
  renderer.render(scene, camera);

  // Extract line segments from geometry
  let segments = extractLineSegments(
    meshGroup,
    camera,
    width,
    height,
    params
  );

  await yieldToBrowser();

  // Clip segments using depth information so export matches on-screen view
  if (depthMap) {
    segments = clipSegmentsWithDepth(segments, depthMap, width, height, camera);
  }

  await yieldToBrowser();

  // Sort by depth (back to front) - this creates the depth effect naturally
  segments.sort((a, b) => a.depth - b.depth);

  await yieldToBrowser();

  // Generate SVG directly from segments (preserves exact geometry)
  const svg = segmentsToSVG(segments, width, height, params.backgroundColor);

  // Download SVG
  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `spiral_view_${Date.now()}.svg`;
  a.click();
  URL.revokeObjectURL(url);
}

