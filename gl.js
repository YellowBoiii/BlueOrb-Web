// The browser's GPU: runs the lists of work the emulator writes (raster/webgl.rs has the same numbers).
// Images hold rows bottom first, so WebGL's window coordinates are the console's.
const IMAGE = 1, FREE = 2, UPLOAD = 3, PROGRAM = 4, DRAW = 5, CLEAR = 6, TRANSFER = 7, COPY_DEPTH = 8, COPY = 9, READ = 10, PRESENT = 11, TABLES = 12, SKIP = 13;
const CONSTANTS = 30, UNIFORM_SIZE = 1632, VERTEX_SIZE = 96, TABLE_ROWS = 30;
const NAMES = ['SOURCE', 'OPERAND', 'COMBINER', 'SCALE'].flatMap((name) => [0, 1, 2, 3, 4, 5].map((i) => name + i))
  .concat('UPDATE', 'TEXTURE_CONFIG', 'LIGHTING', 'ALPHA_TEST', 'DEPTH_MODE', 'DYNAMIC');
const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n';

// vertices come shaded, clipped and placed, with w kept so the rest interpolates with perspective
const PLACED = HEAD + `
layout(location = 0) in vec4 position;
layout(location = 1) in vec4 color;
layout(location = 2) in vec4 texcoords01;
layout(location = 3) in vec4 texcoord2_depth;
layout(location = 4) in vec4 quaternion;
layout(location = 5) in vec4 view;
out vec4 in_color;
out vec4 in_texcoords01;
out vec2 in_texcoord2;
out float in_depth;
out vec4 in_quaternion;
out vec4 in_view;
void main() {
  float depth = texcoord2_depth.z;
  gl_Position = vec4(position.xy, (depth * 2.0 - 1.0) * position.w, position.w);
  in_color = color;
  in_texcoords01 = texcoords01;
  in_texcoord2 = texcoord2_depth.xy;
  in_depth = depth * position.w;
  in_quaternion = quaternion;
  in_view = view;
}`;

// a triangle over the whole viewport
const WHOLE = HEAD + `
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;

// a display transfer, each pixel rounded to the input's format, averaged, then rounded to the output's
const TRANSFERS = HEAD + `
uniform sampler2D source;
uniform ivec2 size, block;
uniform int input_height, output_height, flip, input_format, output_format, source_row, source_height, footprint;
out vec4 color;
uint expand(uint value, uint bits) { return (value << (8u - bits)) | (value >> (2u * bits - 8u)); }
uvec4 quantize(uvec4 c, int format) {
  if (format == 0) return c;
  if (format == 1) return uvec4(c.rgb, 255u);
  if (format == 2) return uvec4(expand(c.r >> 3, 5u), expand(c.g >> 2, 6u), expand(c.b >> 3, 5u), 255u);
  if (format == 3) return uvec4(expand(c.r >> 3, 5u), expand(c.g >> 3, 5u), expand(c.b >> 3, 5u), c.a >= 128u ? 255u : 0u);
  return (c >> 4) * 17u;
}
uvec4 average(ivec2 at, ivec2 over) {
  uvec4 sum = uvec4(0u);
  for (int dy = 0; dy < over.y; dy++) {
    for (int dx = 0; dx < over.x; dx++) {
      int y = at.y * over.y + dy;
      if (flip != 0) y = input_height - 1 - y;
      sum += quantize(uvec4(round(texelFetch(source, ivec2(at.x * over.x + dx, source_height - 1 - source_row - y), 0) * 255.0)), input_format);
    }
  }
  uint count = uint(over.x * over.y);
  return quantize((sum + count / 2u) / count, output_format);
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  at.y = output_height - 1 - at.y;
  if (footprint <= 1) { color = vec4(average(at, block)) / 255.0; return; }
  // a texture made smaller to be blurred holds the console's texels, filtered across the scaled ones
  ivec2 texels = size / footprint, over = block * footprint;
  vec2 p = (vec2(at) + 0.5) / float(footprint) - 0.5;
  ivec2 low = ivec2(floor(p));
  vec2 f = p - vec2(low);
  ivec2 a = clamp(low, ivec2(0), texels - 1), b = clamp(low + 1, ivec2(0), texels - 1);
  vec4 top = mix(vec4(average(a, over)), vec4(average(ivec2(b.x, a.y), over)), f.x);
  vec4 bottom = mix(vec4(average(ivec2(a.x, b.y), over)), vec4(average(b, over)), f.x);
  color = round(mix(top, bottom, f.y)) / 255.0;
}`;

// a depth buffer's samples as colors: their low, middle and high bytes for reading back,
// or like a title reads the buffer as a texture (WebGL keeps the stencil to itself, it reads 0)
const DEPTHS = HEAD + `
uniform sampler2D source;
uniform int as_texture, source_row, source_height, stencil, times;
out vec4 color;
uint d24(float depth) {
  if (!(depth > 0.0)) return 0u;
  if (depth >= 1.0) return 0xFFFFFFu;
  float scaled = depth * 16777216.0, whole = floor(scaled);
  if (depth >= 0.5) return uint(whole) - (depth > 0.5 ? 1u : 0u);
  return uint(whole) + (scaled - whole > 0.5 ? 1u : 0u);
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy) * times + times / 2;
  if (as_texture != 0) at.y = source_height - 1 - source_row - at.y;
  uint depth = d24(texelFetch(source, at, 0).x);
  uvec3 low = uvec3(depth, depth >> 8, depth >> 16) & 0xFFu;
  uvec4 bytes = as_texture == 0 ? uvec4(low, 255u) : stencil != 0 ? uvec4(0u, low.zyx) : uvec4(low.zyx, 255u);
  color = vec4(bytes) / 255.0;
}`;

// a screen upright: the console's lie on their side, a column a row
const SCREENS = HEAD + `
uniform sampler2D source;
uniform int first;
out vec4 color;
void main() { ivec2 at = ivec2(gl_FragCoord.xy); color = vec4(texelFetch(source, ivec2(at.y, first - at.x), 0).rgb, 1.0); }`;

// a screen's picture the emulator drew itself, rows top first
const PICTURES = HEAD + `
uniform sampler2D source;
uniform int times, height;
out vec4 color;
void main() { ivec2 at = ivec2(gl_FragCoord.xy) / times; color = vec4(texelFetch(source, ivec2(at.x, height - 1 - at.y), 0).rgb, 1.0); }`;

// `fragment` is raster.glsl's text, `canvases` the page's two, `scale` how many times the console's resolution
export function renderer({ memory, fragment, canvases, scale = 1 }) {
  const canvas = new OffscreenCanvas(400 * scale, 240 * scale);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance', desynchronized: true });
  if (!gl) return null;
  const screens = canvases.map((shown) => shown.getContext('bitmaprenderer', { alpha: false }));
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const COMPLETE = 0x91B1;
  const counts = { runs: 0, draws: 0, reads: 0, uploads: 0, transfers: 0, programs: 0, waiting: 0, words: 0, readTime: 0, repeats: 0, pictures: 0, skipped: 0 };
  canvas.addEventListener('webglcontextlost', () => { counts.lost = true; });

  // programs
  const shader = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
  const placed = shader(gl.VERTEX_SHADER, PLACED), whole = shader(gl.VERTEX_SHADER, WHOLE);
  const link = (vertex, text) => {
    const program = gl.createProgram(), own = shader(gl.FRAGMENT_SHADER, text);
    gl.attachShader(program, vertex);
    gl.attachShader(program, own);
    gl.linkProgram(program);
    return { program, own, ready: false, made: counts.runs };
  };
  let current = null;
  const use = (program) => { if (current !== program) { gl.useProgram(program); current = program; } };
  const check = (made) => {
    if (!gl.getProgramParameter(made.program, gl.LINK_STATUS)) {
      throw new Error(`shader : ${gl.getShaderInfoLog(made.own) || gl.getProgramInfoLog(made.program)}`);
    }
    gl.deleteShader(made.own);
    made.ready = true;
    use(made.program);
    made.at = new Proxy({}, { get: (known, name) => (name in known ? known[name] : (known[name] = gl.getUniformLocation(made.program, name))) });
  };
  const pass = (text) => { const made = link(whole, text); return () => { if (!made.ready) check(made); use(made.program); return made.at; }; };
  const transfers = pass(TRANSFERS), depths = pass(DEPTHS), showing = pass(SCREENS), pictures = pass(PICTURES);
  const finish = (made) => {
    check(made);
    gl.uniformBlockBinding(made.program, gl.getUniformBlockIndex(made.program, 'Draw'), 0);
    ['texture0', 'texture1', 'texture2', 'tables'].forEach((name, unit) => gl.uniform1i(made.at[name], unit));
  };
  const programs = new Map();
  let forced = 0;
  // the program for a draw, or the one for any draw while its own compiles
  const pick = (id, fallback) => {
    const own = programs.get(id);
    if (own.ready) return own.program;
    if (own.checked !== counts.runs) {
      own.checked = counts.runs;
      // where the browser can't say it's done, it had some time, and asking for one waits for it: one at a time then
      const old = counts.runs - own.made > (parallel ? 600 : 20) && counts.runs - forced > 3;
      if (old || (parallel && gl.getProgramParameter(own.program, COMPLETE))) {
        if (old) forced = counts.runs;
        finish(own);
        return own.program;
      }
    }
    const other = programs.get(fallback);
    if (!other.ready) finish(other);
    counts.waiting++;
    return other.program;
  };

  // images
  const images = new Map(), framebuffers = new Map();
  const units = [null, null, null, null];
  let unit = 0;
  const activate = (n) => { if (unit !== n) { gl.activeTexture(gl.TEXTURE0 + n); unit = n; } };
  const bind = (n, texture) => { if (units[n] !== texture) { activate(n); gl.bindTexture(gl.TEXTURE_2D, texture); units[n] = texture; } };
  const samplers = new Map(), sampling = [null, null, null, null];
  const sample = (n, sampler) => { if (sampling[n] !== sampler) { gl.bindSampler(n, sampler); sampling[n] = sampler; } };
  const make = (kind, width, height, levels, times, id) => {
    const texture = gl.createTexture();
    activate(0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    units[0] = texture;
    gl.texStorage2D(gl.TEXTURE_2D, levels, kind ? gl.DEPTH24_STENCIL8 : gl.RGBA8, width * times, height * times);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return { id, texture, kind, width, height, levels, times, scaled: false, version: 0 };
  };
  let own = 0;
  const scratches = new Map();
  // an image of the console's own size, to go through on the way to or from a bigger one
  const scratch = (kind, width, height) => {
    const key = `${kind} ${width} ${height}`;
    if (!scratches.has(key)) scratches.set(key, make(kind, width, height, 1, 1, --own));
    return scratches.get(key);
  };
  const onto = (color, depth) => {
    const key = (color ? color.id : 0) + 0x100000 * (depth ? depth.id : 0);
    let framebuffer = framebuffers.get(key);
    if (!framebuffer) {
      framebuffer = gl.createFramebuffer();
      framebuffers.set(key, framebuffer);
      framebuffer.images = [color, depth];
      target(framebuffer);
      if (color) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color.texture, 0);
      if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, depth.texture, 0);
    }
    return framebuffer;
  };
  // an image's texture and the framebuffers made with it
  const drop = (image) => {
    for (const [key, framebuffer] of framebuffers) {
      if (framebuffer.images.includes(image)) {
        if (drawing === framebuffer) target(null);
        gl.deleteFramebuffer(framebuffer);
        framebuffers.delete(key);
      }
    }
    for (let n = 0; n < 4; n++) if (units[n] === image.texture) bind(n, null);
    gl.deleteTexture(image.texture);
  };
  const alone = (image) => (image.kind ? onto(null, image) : onto(image, null));
  let drawing; // what draws go into
  const target = (framebuffer) => { if (drawing !== framebuffer) { gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer); drawing = framebuffer; } };

  // the state draws share, set only when it changes
  const state = {};
  const same = (name, key) => state[name] === key || ((state[name] = key), false);
  const toggle = (name, what, on) => { if (!same(name, on)) on ? gl.enable(what) : gl.disable(what); };
  const viewport = (x, y, w, h) => { if (!same('viewport', `${x} ${y} ${w} ${h}`)) gl.viewport(x, y, w, h); };
  const plain = () => {
    toggle('scissor', gl.SCISSOR_TEST, false);
    toggle('depth', gl.DEPTH_TEST, false);
    toggle('stencil', gl.STENCIL_TEST, false);
    toggle('blend', gl.BLEND, false);
    if (!same('mask', 15)) gl.colorMask(true, true, true, true);
  };
  const COMPARES = [gl.NEVER, gl.ALWAYS, gl.EQUAL, gl.NOTEQUAL, gl.LESS, gl.LEQUAL, gl.GREATER, gl.GEQUAL];
  const STENCILS = [gl.KEEP, gl.ZERO, gl.REPLACE, gl.INCR, gl.DECR, gl.INVERT, gl.INCR_WRAP, gl.DECR_WRAP];
  const EQUATIONS = [gl.FUNC_ADD, gl.FUNC_SUBTRACT, gl.FUNC_REVERSE_SUBTRACT, gl.MIN, gl.MAX, gl.FUNC_ADD, gl.FUNC_ADD, gl.FUNC_ADD];
  const FACTORS = [gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.DST_COLOR, gl.ONE_MINUS_DST_COLOR, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA,
    gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.CONSTANT_COLOR, gl.ONE_MINUS_CONSTANT_COLOR, gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA, gl.SRC_ALPHA_SATURATE, gl.ONE];
  const WRAPS = [gl.CLAMP_TO_EDGE, gl.REPEAT, gl.MIRRORED_REPEAT, gl.CLAMP_TO_EDGE];
  const sampler = (key) => {
    let made = samplers.get(key);
    if (made) return made;
    made = gl.createSampler();
    const linear = key >> 1 & 1, between = key >> 2 & 1;
    gl.samplerParameteri(made, gl.TEXTURE_MAG_FILTER, key & 1 ? gl.LINEAR : gl.NEAREST);
    gl.samplerParameteri(made, gl.TEXTURE_MIN_FILTER, !(key & 8) ? (linear ? gl.LINEAR : gl.NEAREST)
      : between ? (linear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR) : (linear ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST));
    gl.samplerParameteri(made, gl.TEXTURE_WRAP_S, WRAPS[key >> 4 & 3]);
    gl.samplerParameteri(made, gl.TEXTURE_WRAP_T, WRAPS[key >> 6 & 3]);
    gl.samplerParameterf(made, gl.TEXTURE_MIN_LOD, key >> 8 & 15);
    gl.samplerParameterf(made, gl.TEXTURE_MAX_LOD, key >> 12 & 15);
    samplers.set(key, made);
    return made;
  };

  // buffers
  const vertices = gl.createBuffer(), indices = gl.createBuffer(), uniforms = gl.createBuffer();
  const nothing = gl.createVertexArray(), layout = gl.createVertexArray();
  gl.bindVertexArray(layout);
  gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  for (let i = 0; i < 6; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, VERTEX_SIZE, i * 16);
  }
  let arrays = layout;
  const attributes = (array) => { if (arrays !== array) { gl.bindVertexArray(array); arrays = array; } };
  const tables = [];
  const blank = make(0, 1, 1, 1, 1, --own);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

  const fill = (on, x, y, w, h) => {
    plain();
    target(on);
    attributes(nothing);
    viewport(x, y, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const blit = (from, box, to, box2, bits) => {
    plain();
    // first, as making one binds it
    const input = alone(from);
    target(alone(to));
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, input);
    gl.blitFramebuffer(...box, ...box2, bits, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawing);
  };
  const everything = (kind) => (kind ? gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT : gl.COLOR_BUFFER_BIT);
  const source = (image) => { bind(0, image.texture); sample(0, null); };

  const read = (image, at) => {
    const { width, height, times, kind } = image;
    const started = performance.now();
    let from = image;
    if (kind) {
      from = scratch(0, width, height);
      const is = depths();
      source(image);
      gl.uniform1i(is.as_texture, 0);
      gl.uniform1i(is.times, times);
      fill(alone(from), 0, 0, width, height);
    } else if (times > 1) {
      from = scratch(0, width, height);
      blit(image, [0, 0, width * times, height * times], from, [0, 0, width, height], gl.COLOR_BUFFER_BIT);
    }
    target(alone(from));
    const out = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    new Uint8Array(memory.buffer).set(out, at);
    counts.reads++;
    counts.readTime += performance.now() - started;
  };

  // what each screen shows: a picture that did not change is not drawn and handed over again
  const shown = [null, null];
  const show = (which) => {
    const bitmap = canvas.transferToImageBitmap();
    screens[which].transferFromImageBitmap(bitmap);
  };

  // Pictures the emulator leaves out because the page is late (raster/webgl.rs says which): nothing is drawn in the
  // buffer both screens come from, what's handed over is stale, and the screens keep what they show.
  const BEHIND = 60, KEEP_DRAWING = 180;
  let skip = false, wholeUntil = 0;
  // the GPU has work left from a while ago, more would pile up seconds of it until everything stands still
  const behind = () => fence !== null && performance.now() - fenced > BEHIND
    && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED;
  // the game keeps pictures for itself (behind a menu, before a battle), those have to be there
  const wanted = (image) => { if (image.screens) wholeUntil = counts.runs + KEEP_DRAWING; };
  const mustDraw = () => counts.runs < wholeUntil;

  function run(lists) {
    const buffer = memory.buffer, at = new Uint32Array(buffer, lists >>> 0, 10);
    const words = new Uint32Array(buffer, at[0], at[1] / 4), signed = new Int32Array(buffer, at[0], at[1] / 4);
    const bytes = at[8];
    counts.runs++;
    counts.words += words.length;
    if (at[3]) {
      attributes(layout);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(buffer, at[2], at[3]), gl.STREAM_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(buffer, at[4], at[5]), gl.STREAM_DRAW);
      gl.bindBuffer(gl.UNIFORM_BUFFER, uniforms);
      gl.bufferData(gl.UNIFORM_BUFFER, new Uint8Array(buffer, at[6], at[7]), gl.STREAM_DRAW);
      state.uniforms = null;
    }
    for (let i = 0; i < words.length;) {
      switch (words[i++]) {
        case DRAW: {
          if (skip && images.get(words[i + 2]).screens) { i += 26; break; }
          const program = pick(words[i], words[i + 1]);
          use(program);
          const color = images.get(words[i + 2]), depth = words[i + 3] ? images.get(words[i + 3]) : null, s = color.times;
          color.version++;
          target(onto(color, depth));
          attributes(layout);
          viewport(0, words[i + 4] * s, words[i + 5] * s, words[i + 6] * s);
          toggle('scissor', gl.SCISSOR_TEST, true);
          const x = words[i + 7], y = words[i + 8], w = words[i + 9], h = words[i + 10];
          if (!same('box', x + y * 4096 + (w + h * 4096) * 16777216)) gl.scissor(x * s, y * s, w * s, h * s);
          const flags = words[i + 11], test = words[i + 12], op = words[i + 13];
          toggle('depth', gl.DEPTH_TEST, (flags & 1) !== 0);
          if (flags & 1) {
            if (!same('compare', flags >> 8 & 7)) gl.depthFunc(COMPARES[flags >> 8 & 7]);
            if (!same('writes', flags & 2)) gl.depthMask((flags & 2) !== 0);
          }
          toggle('stencil', gl.STENCIL_TEST, (flags & 4) !== 0);
          if (flags & 4) {
            if (!same('test', test)) gl.stencilFunc(COMPARES[test >> 4 & 7], test >> 16 & 255, test >>> 24);
            if (!same('op', op)) gl.stencilOp(STENCILS[op & 7], STENCILS[op >> 4 & 7], STENCILS[op >> 8 & 7]);
            const mask = flags & 8 ? test >> 8 & 255 : 0;
            if (!same('stencils', mask)) gl.stencilMask(mask);
          }
          toggle('blend', gl.BLEND, (flags & 16) !== 0);
          if (flags & 16) {
            const blend = words[i + 14], constant = words[i + 15];
            if (!same('function', blend)) {
              gl.blendEquationSeparate(EQUATIONS[blend & 7], EQUATIONS[blend >> 8 & 7]);
              gl.blendFuncSeparate(FACTORS[blend >> 16 & 15], FACTORS[blend >> 20 & 15], FACTORS[blend >> 24 & 15], FACTORS[blend >>> 28]);
            }
            if (!same('constant', constant)) gl.blendColor((constant & 255) / 255, (constant >> 8 & 255) / 255, (constant >> 16 & 255) / 255, (constant >>> 24) / 255);
          }
          const mask = flags >> 12 & 15;
          if (!same('mask', mask)) gl.colorMask((mask & 1) !== 0, (mask & 2) !== 0, (mask & 4) !== 0, (mask & 8) !== 0);
          for (let n = 0; n < 3; n++) {
            const id = words[i + 16 + n];
            bind(n, id ? images.get(id).texture : blank.texture);
            sample(n, id ? sampler(words[i + 19 + n]) : null);
          }
          const uniform = words[i + 22], slot = words[i + 23];
          if (!same('uniforms', uniform)) gl.bindBufferRange(gl.UNIFORM_BUFFER, 0, uniforms, uniform, UNIFORM_SIZE);
          bind(3, slot === 0xFFFFFFFF ? blank.texture : tables[slot]);
          gl.drawElements(gl.TRIANGLES, words[i + 25], gl.UNSIGNED_INT, words[i + 24] * 4);
          counts.draws++;
          i += 26;
          break;
        }
        case UPLOAD: {
          const image = images.get(words[i]), level = words[i + 1], width = words[i + 2], height = words[i + 3], from = bytes + words[i + 4];
          image.version++;
          const into = image.times > 1 ? scratch(image.kind, width, height) : image;
          bind(0, into.texture);
          activate(0);
          if (image.kind) gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, width, height, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8, new Uint32Array(buffer, from, width * height));
          else gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(buffer, from, width * height * 4));
          if (into !== image) {
            gl.depthMask(true); gl.stencilMask(255); state.writes = state.stencils = null;
            blit(into, [0, 0, width, height], image, [0, 0, width * image.times, height * image.times], everything(image.kind));
          }
          counts.uploads++;
          i += 5;
          break;
        }
        case CLEAR: {
          const image = images.get(words[i]), s = image.times;
          if (skip && image.screens) { i += 5; break; }
          image.version++;
          plain();
          target(alone(image));
          if (words[i + 2] !== image.height) {
            toggle('scissor', gl.SCISSOR_TEST, true);
            state.box = null;
            gl.scissor(0, words[i + 1] * s, image.width * s, words[i + 2] * s);
          }
          const value = words[i + 3];
          if (image.kind) {
            gl.depthMask(true); gl.stencilMask(255); state.writes = state.stencils = null;
            gl.clearBufferfi(gl.DEPTH_STENCIL, 0, value / 0xFFFFFF, words[i + 4]);
          } else {
            gl.clearBufferfv(gl.COLOR, 0, [(value & 255) / 255, (value >> 8 & 255) / 255, (value >> 16 & 255) / 255, (value >>> 24) / 255]);
          }
          i += 5;
          break;
        }
        case TRANSFER: {
          const from = images.get(words[i]), to = images.get(words[i + 1]), s = to.times;
          if (words[i + 2] === 240 && (words[i + 3] === 400 || words[i + 3] === 320)) {
            from.screens = true;
            to.stale = skip;
            if (skip) { i += 13; break; }
          }
          to.version++;
          const [width, height, input, output, blockX, blockY, flip, format, format2, row, blurred] = words.subarray(i + 2, i + 13);
          const is = transfers();
          source(from);
          gl.uniform2i(is.size, width * s, height * s);
          gl.uniform2i(is.block, blockX, blockY);
          gl.uniform1i(is.input_height, input * s);
          gl.uniform1i(is.output_height, output * s);
          gl.uniform1i(is.flip, flip);
          gl.uniform1i(is.input_format, format);
          gl.uniform1i(is.output_format, format2);
          gl.uniform1i(is.source_row, row * s);
          gl.uniform1i(is.source_height, from.height * s);
          gl.uniform1i(is.footprint, blurred ? s : 0);
          fill(alone(to), 0, (output - height) * s, width * s, height * s);
          counts.transfers++;
          i += 13;
          break;
        }
        case COPY_DEPTH: {
          const from = images.get(words[i]), to = images.get(words[i + 1]), s = to.times;
          to.version++;
          const is = depths();
          source(from);
          gl.uniform1i(is.as_texture, 1);
          gl.uniform1i(is.times, 1);
          gl.uniform1i(is.source_row, words[i + 4] * s);
          gl.uniform1i(is.source_height, from.height * s);
          gl.uniform1i(is.stencil, words[i + 5]);
          fill(alone(to), 0, 0, words[i + 2] * s, words[i + 3] * s);
          i += 6;
          break;
        }
        case COPY: {
          const from = images.get(words[i]), to = images.get(words[i + 5]), a = from.times, b = to.times;
          wanted(from);
          to.version++;
          const [x, y, w, h] = words.subarray(i + 1, i + 5), x2 = words[i + 6], y2 = words[i + 7];
          let box = [x * a, y * a, (x + w) * a, (y + h) * a], source = from;
          if (from === to) {
            // WebGL refuses to copy an image onto itself, even between two parts of it
            source = scratch(0, from.width * a, from.height * a);
            blit(from, box, source, box, gl.COLOR_BUFFER_BIT);
          }
          blit(source, box, to, [x2 * b, y2 * b, (x2 + w) * b, (y2 + h) * b], gl.COLOR_BUFFER_BIT);
          i += 8;
          break;
        }
        case READ:
          wanted(images.get(words[i]));
          read(images.get(words[i]), words[i + 2]);
          i += 3;
          break;
        case PRESENT: {
          const which = words[i], image = images.get(words[i + 1]), s = image.times, last = shown[which];
          if ((image.stale && last) || (last && last.image === image && last.version === image.version && last.first === words[i + 2] && last.times === s)) {
            counts.repeats++;
            i += 4;
            break;
          }
          mark();
          shown[which] = { image, version: image.version, first: words[i + 2], times: s };
          const is = showing();
          source(image);
          gl.uniform1i(is.first, (signed[i + 2] + 1) * s - 1);
          fill(null, 0, 0, (which ? 320 : 400) * scale, 240 * scale);
          show(which);
          i += 4;
          break;
        }
        case TABLES: {
          const slot = words[i], from = bytes + words[i + 1];
          if (!tables[slot]) {
            tables[slot] = gl.createTexture();
            bind(3, tables[slot]);
            activate(3);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, 256, TABLE_ROWS);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          }
          bind(3, tables[slot]);
          activate(3);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, TABLE_ROWS, gl.RG, gl.FLOAT, new Float32Array(buffer, from, 256 * TABLE_ROWS * 2));
          i += 2;
          break;
        }
        case SKIP:
          skip = words[i++] !== 0;
          counts.pictures++;
          if (skip) counts.skipped++;
          break;
        case IMAGE: {
          const image = make(words[i + 1], words[i + 2], words[i + 3], words[i + 4], words[i + 5] ? scale : 1, words[i]);
          image.scaled = words[i + 5] !== 0;
          images.set(words[i], image);
          i += 6;
          break;
        }
        case FREE: {
          const id = words[i++];
          drop(images.get(id));
          images.delete(id);
          break;
        }
        case PROGRAM: {
          const constants = [...words.subarray(i + 1, i + 1 + CONSTANTS)].map((value, n) => `const uint ${NAMES[n]} = ${value}u;\n`);
          const depth = words[i + 1 + 28] & 4 ? '#define WRITES_DEPTH\n' : '';
          programs.set(words[i], link(placed, HEAD + depth + constants.join('') + fragment));
          counts.programs++;
          i += 1 + CONSTANTS;
          break;
        }
        default:
          throw new Error(`gl: unknown work ${words[i - 1]} at ${i - 1}`);
      }
    }
  }

  // draws at another multiple of the console's resolution from now on, with what is drawn so far kept
  function resize(times) {
    if (times === scale) return;
    scale = times;
    canvas.width = 400 * scale;
    canvas.height = 240 * scale;
    gl.depthMask(true); gl.stencilMask(255); state.writes = state.stencils = null;
    for (const [id, old] of images) {
      if (!old.scaled) continue;
      const image = make(old.kind, old.width, old.height, old.levels, scale, --own);
      blit(old, [0, 0, old.width * old.times, old.height * old.times], image, [0, 0, old.width * scale, old.height * scale], everything(old.kind));
      drop(old);
      image.scaled = true;
      image.screens = old.screens;
      image.stale = old.stale;
      images.set(id, image);
    }
    for (const [key, old] of scratches) { drop(old); scratches.delete(key); }
    shown.forEach((last) => { if (last) last.version = -1; });
  }

  let fence = null, fenced = 0, drawn = 0;
  // a few times a second, right before a picture goes up, which sends it along
  const mark = () => {
    const now = performance.now();
    if (fence || counts.draws === drawn || now - fenced < 100) return;
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    fenced = now;
    drawn = counts.draws;
  };
  // how long the GPU takes to get done with a frame's work, in milliseconds, none while it isn't done yet
  function lag() {
    let took = null;
    const now = performance.now();
    if (fence && gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(fence);
      fence = null;
      took = now - fenced;
    }
    return took ?? (fence && now - fenced > 200 ? now - fenced : null);
  }

  // shows a picture the emulator drew itself, RGBA rows top first
  function picture(which, pixels) {
    shown[which] = null;
    const width = which ? 320 : 400, image = scratch(0, width, 240), is = pictures();
    source(image);
    activate(0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, 240, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.uniform1i(is.times, scale);
    gl.uniform1i(is.height, 240);
    fill(null, 0, 0, width * scale, 240 * scale);
    show(which);
  }

  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  return { run, picture, resize, lag, behind, mustDraw, scale: () => scale, counts, name, error: () => gl.getError() };
}
