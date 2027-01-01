import type { Scene } from "@babylonjs/core";
import { ArcRotateCamera, Color4 } from "@babylonjs/core";

/**
 * Viewport configuration settings
 */
export interface ViewportConfig {
  backgroundColor: Color4;
  isPerspective: boolean;
  fieldOfView: number;
  nearClipPlane: number;
  farClipPlane: number;
  showAxes: boolean;
  showGrid: boolean;
}

/**
 * Default viewport configuration
 */
export const DEFAULT_VIEWPORT_CONFIG: ViewportConfig = {
  backgroundColor: new Color4(0.1, 0.1, 0.1, 1.0), // Dark gray
  isPerspective: true,
  fieldOfView: 0.8, // ~45 degrees
  nearClipPlane: 0.1,
  farClipPlane: 1000,
  showAxes: true,
  showGrid: false,
};

/**
 * Manages viewport configuration and settings
 */
export class ViewportSettings {
  private config: ViewportConfig;
  private camera: ArcRotateCamera;
  private orthographicScale?: number;

  constructor(
    _scene: Scene,
    camera: ArcRotateCamera,
    initialConfig?: Partial<ViewportConfig>,
  ) {
    this.camera = camera;
    this.config = { ...DEFAULT_VIEWPORT_CONFIG, ...initialConfig };
    this.applyConfig();
  }

  /**
   * Apply current configuration to scene and camera
   */
  private applyConfig(): void {
    // Apply current configuration to scene and camera
    // Note: clearColor removed to use Babylon.js default background

    // Field of view
    this.camera.fov = this.config.fieldOfView;
    this.setPerspective(this.config.isPerspective);

    // Clipping planes
    this.camera.minZ = this.config.nearClipPlane;
    this.camera.maxZ = this.config.farClipPlane;
  }

  /**
   * Toggle between perspective and orthographic camera
   */
  togglePerspective(): void {
    this.setPerspective(!this.config.isPerspective);
  }

  /**
   * Set perspective mode
   */
  setPerspective(isPerspective: boolean): void {
    this.config.isPerspective = isPerspective;
    const camera = this.camera;
    if (isPerspective) {
      camera.mode = ArcRotateCamera.PERSPECTIVE_CAMERA;
      this.orthographicScale = undefined;
      camera.orthoTop = null;
      camera.orthoBottom = null;
      camera.orthoLeft = null;
      camera.orthoRight = null;
    } else {
      camera.mode = ArcRotateCamera.ORTHOGRAPHIC_CAMERA;
      this.updateOrthographicBounds();
    }
  }

  /** Resize and zoom from the same scale, even when both happen in one render. */
  updateOrthographicBounds(): void {
    const camera = this.camera;
    if (camera.mode !== ArcRotateCamera.ORTHOGRAPHIC_CAMERA) return;
    // Match perspective on entry. Later FOV changes only affect perspective.
    this.orthographicScale ??= Math.tan(camera.fov / 2);

    const engine = camera.getEngine();
    const canvas = engine.getRenderingCanvas();
    // Babylon reuses the previous buffer size for a collapsed CSS axis.
    // Detached render surfaces have no layout, so use their buffer directly.
    if (
      canvas &&
      canvas.isConnected !== false &&
      (canvas.clientWidth === 0 || canvas.clientHeight === 0)
    ) {
      return;
    }
    const aspect = engine.getAspectRatio(camera, true);
    if (!Number.isFinite(aspect) || aspect <= 0) return;

    const halfHeight = camera.radius * this.orthographicScale;
    const halfWidth = halfHeight * aspect;
    camera.orthoTop = halfHeight;
    camera.orthoBottom = -halfHeight;
    camera.orthoLeft = -halfWidth;
    camera.orthoRight = halfWidth;
  }

  /**
   * Set field of view (in radians)
   */
  setFieldOfView(fov: number): void {
    this.config.fieldOfView = Math.max(0.1, Math.min(Math.PI, fov));
    this.camera.fov = this.config.fieldOfView;
  }

  /**
   * Set field of view in degrees
   */
  setFieldOfViewDegrees(degrees: number): void {
    this.setFieldOfView((degrees * Math.PI) / 180);
  }

  /**
   * Set near clipping plane
   */
  setNearClipPlane(distance: number): void {
    this.config.nearClipPlane = Math.max(0.01, distance);
    this.camera.minZ = this.config.nearClipPlane;
  }

  /**
   * Set far clipping plane
   */
  setFarClipPlane(distance: number): void {
    this.config.farClipPlane = Math.max(
      this.config.nearClipPlane + 1,
      distance,
    );
    this.camera.maxZ = this.config.farClipPlane;
  }

  /**
   * Toggle axes visibility
   */
  toggleAxes(): void {
    this.config.showAxes = !this.config.showAxes;
  }

  /**
   * Toggle grid visibility
   */
  toggleGrid(): void {
    this.config.showGrid = !this.config.showGrid;
  }

  /**
   * Get current configuration
   */
  getConfig(): Readonly<ViewportConfig> {
    return { ...this.config };
  }

  /**
   * Update configuration
   */
  updateConfig(updates: Partial<ViewportConfig>): void {
    this.config = { ...this.config, ...updates };
    this.applyConfig();
  }

  /**
   * Reset to default configuration
   */
  reset(): void {
    this.config = { ...DEFAULT_VIEWPORT_CONFIG };
    this.applyConfig();
  }
}
