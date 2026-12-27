import assert from 'node:assert/strict';
import test from 'node:test';

import { loadSrcModule } from './srcModuleLoader.ts';

const mod = await loadSrcModule<typeof import('../../../src/core/rendererType.ts')>('src/core/rendererType.ts');

test('isSoftwareWebGLRenderer: ловит программные растеризаторы и не трогает аппаратные GPU', () => {
    const software = [
        'Google SwiftShader',
        'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
        'ANGLE (Mesa, llvmpipe (LLVM 17.0.6 256 bits), OpenGL 4.5)',
        'llvmpipe (LLVM 15.0.7, 256 bits)',
        'softpipe',
        'llvmpipe (LLVM 17.0.0, 128 bits) lavapipe',
        'Microsoft Basic Render Driver',
        'Software Rasterizer'
    ];
    for (const name of software) assert.equal(mod.isSoftwareWebGLRenderer(name), true, name);

    const hardware = [
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'Apple M2 Pro',
        'AMD Radeon RX 7800 XT',
        'Adreno (TM) 740',
        'Mali-G715'
    ];
    for (const name of hardware) assert.equal(mod.isSoftwareWebGLRenderer(name), false, name);
});
