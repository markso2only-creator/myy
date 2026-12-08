// Шейдеры 3D-планеты PRISM. Сфера и кольцо считаются лучом прямо во фрагментном шейдере (без геометрии и текстур):
// объёмное освещение, терминатор, тень кольца, блик, стеклянная кромка (Френель), отражение софтбокса, атмосфера.
// GLSL ES 1.00 — работает в WebGL1 и WebGL2 (WebView2 / ANGLE).

export const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

export const FRAG = `
precision highp float;
uniform vec2  uRes;
uniform float uTime;     // накопленное «время планеты» (скорость меняется без скачков)
uniform vec3  uC1;       // основной цвет
uniform vec3  uC2;       // второй цвет
uniform vec3  uHi;       // светлый акцент
uniform float uEnergy;   // 0..1 — реакция на генерацию / клик
uniform vec2  uTilt;     // наклон от курсора, радианы
uniform float uLight;    // 1 — светлая тема (мягче свечение)

const float R = 0.31;            // радиус сферы в долях высоты холста
const float RING_IN = 1.30;
const float RING_OUT = 1.84;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1); p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s;
}
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1,0,0, 0,c,-s, 0,s,c); }
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c,0,s, 0,1,0, -s,0,c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c,-s,0, s,c,0, 0,0,1); }

// плотность кольца в точке плоскости (локальные координаты планеты)
float ringDensity(vec3 pr) {
  float r = length(pr.xz);
  float k = (r - RING_IN) / (RING_OUT - RING_IN);
  if (k <= 0.0 || k >= 1.0) return 0.0;
  float edge = smoothstep(0.0, 0.06, k) * smoothstep(1.0, 0.9, k);
  float bands = 0.5 + 0.5 * sin(k * 46.0 + fbm(vec3(k * 9.0, 0.3, 1.0)) * 6.0);
  float grain = fbm(vec3(k * 30.0, 2.0, 0.0));
  float gap = smoothstep(0.50, 0.54, k) * (1.0 - smoothstep(0.58, 0.62, k)); // щель Кассини
  return edge * (0.30 + 0.55 * bands * (0.6 + 0.8 * grain)) * (1.0 - 0.85 * gap);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  vec2 p = uv / R;                                // единичная сфера
  float px = 1.0 / (R * uRes.y);                  // размер пикселя в единицах радиуса

  // ориентация планеты: наклон оси, крен кольца и лёгкий параллакс от курсора
  mat3 O = rotZ(-0.30) * rotX(-0.32 + uTilt.y * 0.4) * rotY(uTilt.x * 0.5);
  mat3 M = O;                                     // мир -> локальные (транспонирование ортогональной = обратная)
  // для ортогональной матрицы M^-1 = M^T; GLSL ES 1.00 без transpose(): умножение вектора слева даёт M^T * v
  vec3 ro = vec3(0.0, 0.0, 5.0) * M;
  vec3 rd = normalize(vec3(p * 0.2043, -1.0)) * M;
  vec3 Lw = normalize(vec3(-0.55 + 0.12 * sin(uTime * 0.11), 0.62 + 0.08 * cos(uTime * 0.09), 0.65)); // мягко «плывущий» свет
  vec3 L = Lw * M;
  vec3 V = -rd;

  // --- сфера
  float b = dot(ro, rd), c = dot(ro, ro) - 1.0;
  float h = b * b - c;
  float tS = 1e9;
  float cover = clamp((1.0 - length(p)) / px + 0.5, 0.0, 1.0);
  vec4 base = vec4(0.0);
  if (h > 0.0 || cover > 0.0) {
    float hh = max(h, 0.0);
    tS = -b - sqrt(hh);
    vec3 pl = ro + rd * tS;
    vec3 n = normalize(pl);

    // поверхность: вращение + газовые полосы + светлые завихрения
    vec3 q = rotY(uTime * 0.07) * n;
    float flow = uTime * (0.05 + 0.10 * uEnergy);
    float w = fbm(q * 2.2 + vec3(0.0, flow, 0.0));
    float w2 = fbm(q * 4.0 + w * 2.0 + vec3(flow, 0.0, 0.0));
    float band = 0.5 + 0.5 * sin(q.y * 7.5 + w * 4.2 + w2 * 1.5);
    vec3 deep = uC1 * 0.42;
    vec3 albedo = mix(deep, uC1, smoothstep(0.1, 0.9, band));
    albedo = mix(albedo, uC2, smoothstep(0.50, 0.95, w2) * 0.55);
    albedo = mix(albedo, uHi, smoothstep(0.72, 0.98, w * 0.6 + w2 * 0.55) * 0.55);

    // освещение
    float ndl = dot(n, L);
    float diff = smoothstep(-0.20, 1.0, ndl);
    // тень кольца на планете
    float shadow = 1.0;
    if (L.y != 0.0) {
      float s = -pl.y / L.y;
      if (s > 0.0) shadow = 1.0 - 0.75 * ringDensity(pl + L * s);
    }
    float lit = diff * shadow;
    vec3 col = albedo * (0.16 + 1.10 * lit);
    col += uC2 * 0.18 * (1.0 - diff) * smoothstep(-0.5, 0.2, ndl) * 0.8;      // тёплый/холодный отсвет у терминатора
    vec3 Hh = normalize(L + V);
    float spec = pow(max(dot(n, Hh), 0.0), 48.0) * 0.55 * shadow;
    float sheen = pow(max(dot(n, Hh), 0.0), 9.0) * 0.12 * shadow;
    // стеклянная кромка и отражение софтбокса
    float ndv = max(dot(n, V), 0.0);
    float fres = pow(1.0 - ndv, 3.0);
    vec3 refl = reflect(rd, n);
    float box = smoothstep(0.80, 0.97, dot(refl, normalize(Lw * M + vec3(-0.1, 0.35, 0.2))));
    vec3 env = mix(uC1 * 0.25, uHi, clamp(refl.y * 0.5 + 0.5, 0.0, 1.0)) * 0.55 + vec3(box * 0.9);
    col += env * (0.10 + 0.75 * fres) * (0.35 + 0.65 * diff);
    col += vec3(1.0) * (spec + sheen);
    col += uHi * fres * (0.30 + 0.5 * uEnergy) * (0.4 + 0.6 * diff);           // атмосфера
    col *= 1.0 + 0.20 * uEnergy;
    base = vec4(col * cover, cover);
  }

  // свечение вокруг планеты
  float d = length(p);
  float glowK = mix(0.42, 0.20, uLight) * (1.0 + 0.9 * uEnergy);
  float glow = exp(-(d - 1.0) * 3.2) * glowK * (1.0 - cover) * step(0.0, d - 0.9);
  vec3 glowCol = mix(uC1, uHi, 0.45) * glow;
  base.rgb += glowCol;
  base.a = clamp(base.a + glow * 0.9, 0.0, 1.0);

  // --- кольцо
  vec4 ring = vec4(0.0);
  float tR = 1e9;
  if (abs(rd.y) > 1e-4) {
    tR = -ro.y / rd.y;
    if (tR > 0.0) {
      vec3 pr = ro + rd * tR;
      float dens = ringDensity(pr);
      if (dens > 0.0) {
        float k = (length(pr.xz) - RING_IN) / (RING_OUT - RING_IN);
        // тень планеты на кольце
        float bb = dot(pr, L), cc = dot(pr, pr) - 1.0, hq = bb * bb - cc;
        float sh = (bb < 0.0 && hq > 0.0) ? smoothstep(0.0, 0.35, hq) : 0.0;
        vec3 rc = mix(uC2, uHi, 0.45 + 0.4 * sin(k * 12.0));
        rc = mix(rc, vec3(1.0), 0.25);
        float lightSide = 0.35 + 0.65 * abs(dot(vec3(0.0, 1.0, 0.0), L));
        vec3 col = rc * (0.18 + 0.95 * lightSide * (1.0 - 0.85 * sh));
        float a = clamp(dens * (0.9 + 0.3 * uEnergy), 0.0, 0.95);
        ring = vec4(col * a, a);
      }
    }
  }

  // --- композиция (premultiplied alpha)
  vec4 outc;
  bool ringFront = tR < tS;
  if (ringFront) outc = ring + base * (1.0 - ring.a);
  else outc = base + ring * (1.0 - base.a);

  // лёгкий тональный маппинг, чтобы блик не «выжигал» цвет
  outc.rgb = outc.rgb / (1.0 + 0.18 * outc.rgb);
  outc.rgb = min(outc.rgb, vec3(outc.a));
  gl_FragColor = outc;
}
`;
