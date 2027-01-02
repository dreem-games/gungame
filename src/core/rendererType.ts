// With software WebGL (SwiftShader in headless CI, llvmpipe/lavapipe without a GPU), 2D sprites render slower
// than with Canvas2D (Skia on the CPU): WebGL rasterizes quads per sample, while Skia blits textures with SIMD.
const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render/i;

export function isSoftwareWebGLRenderer(rendererName: string): boolean {
    return SOFTWARE_RENDERER_RE.test(rendererName);
}

/** Browser GL renderer name without creating Phaser.Game (to choose between WebGL and Canvas2D). */
export function probeWebGLRendererName(createCanvas: () => HTMLCanvasElement): string | null {
    const canvas = createCanvas();
    const gl = canvas.getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
}
