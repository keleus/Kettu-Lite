// Native WGSL port of features/session/new-session/glow-shader.ts.
export const lightField = `
struct Uniforms {
  cool: vec4f, violet: vec4f, rose: vec4f, warm: vec4f,
  box: vec4f, pointer: vec4f, strength: f32, start: f32
}

fn gradient(cell: vec3f) -> vec3f {
  let p = vec3f(dot(cell, vec3f(127.1,311.7,74.7)), dot(cell, vec3f(269.5,183.3,246.1)),
                dot(cell, vec3f(113.5,271.9,124.6)));
  return vec3f(-1.0) + 2.0 * fract(sin(p) * 43758.5453);
}
fn corner(cell: vec3f, f: vec3f, o: vec3f) -> f32 {
  return dot(gradient(cell + o), f - o);
}
fn swellAt(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - vec3f(15.0)) + vec3f(10.0));
  let k = vec2f(0.0,1.0);
  return mix(mix(mix(corner(i, f, k.xxx), corner(i, f, k.yxx), u.x),
                 mix(corner(i, f, k.xyx), corner(i, f, k.yyx), u.x), u.y),
             mix(mix(corner(i, f, k.xxy), corner(i, f, k.yxy), u.x),
                 mix(corner(i, f, k.xyy), corner(i, f, k.yyy), u.x), u.y), u.z);
}
fn palette(x:f32) -> vec3f {
  if x < 0.4 {return mix(uniforms.cool.rgb,uniforms.violet.rgb,smoothstep(0.0,0.4,x));}
  if x < 0.72 {return mix(uniforms.violet.rgb,uniforms.rose.rgb,smoothstep(0.4,0.72,x));}
  return mix(uniforms.rose.rgb,uniforms.warm.rgb,smoothstep(0.72,1.0,x));
}
fn shade(uv:vec2f) -> vec4f {
  let p = uv * nsh.size - uniforms.box.xy;
  let unit = uniforms.box.z / 320.0;
  let q = p / unit;
  let lean = (uniforms.pointer.xy - uniforms.box.xy) / unit * uniforms.pointer.z;
  let t = (uniforms.start + nsh.time) * 0.32;
  let swell = swellAt(vec3f(q / 330.0, t * 0.5)) + 0.3 * swellAt(vec3f(q / 170.0, t * 0.7 + 5.0));
  let toward = dot(q, lean) / (length(q) * length(lean) + 1.0);
  let reach = 104.0 + 105.0 * swell + 34.0 * toward * uniforms.pointer.z;
  let edgeVec = abs(p) - uniforms.box.zw + vec2f(16.0);
  let away = max((length(max(edgeVec,vec2f(0.0))) - 16.0) / unit,0.0);
  let edge = exp(-pow(away / max(reach,44.0),1.1));
  let wide = q / vec2f(560.0,330.0);
  let alpha = edge * 0.36 + exp(-dot(wide,wide)*1.6)*0.1;
  let shadeBelow = smoothstep(40.0,150.0,q.y) * (1.0-smoothstep(120.0,620.0,abs(q.x)));
  let turn = 0.35 * sin(t*0.35) + 0.25;
  let along = dot(q/vec2f(400.0,260.0),vec2f(cos(turn),sin(turn))) + 0.75*swellAt(vec3f(q/420.0,t*0.4+11.0));
  let grain = fract(52.982 * fract(dot(floor(uv*nsh.size*nsh.scale),vec2f(0.067,0.0058))));
  let a = alpha * mix(1.0,0.62,shadeBelow) * uniforms.strength * (0.95+grain*0.1);
  return vec4f(palette(smoothstep(-1.15,1.15,along)),a);
}
`
