// Submit a complete set of links before the first synchronous status query.
// WebGL can compile independent programs together. Check individual shaders
// only to recover a useful compiler log if linking failed.
function linkPrograms(gl, sources, describe) {
  const programs = [];
  const shaders = new Map();
  function compile(type, source) {
    const key = type + ':' + source;
    if (shaders.has(key)) return shaders.get(key);
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Optical shader unavailable');
    shaders.set(key, shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  }
  try {
    for (const { vertex, fragment } of sources) {
      const program = gl.createProgram();
      if (!program) throw new Error('Optical program unavailable');
      programs.push(program);
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
      gl.linkProgram(program);
    }
    for (const program of programs) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue;
      for (const shader of shaders.values()) {
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'Optical shader failed');
      }
      throw new Error(gl.getProgramInfoLog(program) || 'Optical program failed');
    }
    return programs.map(program => describe(gl, program));
  } catch (error) {
    for (const program of programs) gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders.values()) gl.deleteShader(shader);
  }
}

module.exports = { linkPrograms };
