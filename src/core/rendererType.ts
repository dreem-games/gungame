// На программном WebGL (SwiftShader в headless CI, llvmpipe/lavapipe без GPU) 2D-спрайты рисуются медленнее,
// чем через Canvas2D (Skia на CPU): WebGL растеризует квады по сэмплам, а Skia блиттит текстуры SIMD-ом.
const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render/i;

export function isSoftwareWebGLRenderer(rendererName: string): boolean {
    return SOFTWARE_RENDERER_RE.test(rendererName);
}

/** Имя GL-рендерера браузера без создания Phaser.Game (для выбора между WebGL и Canvas2D). */
export function probeWebGLRendererName(createCanvas: () => HTMLCanvasElement): string | null {
    const canvas = createCanvas();
    const gl = canvas.getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
}
