// Procedural tileable 256x256 WebGL textures (zero external assets).

function makeCanvas(size = 256) {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  return c;
}

function noiseDots(ctx, size, count, dark = 0.08, light = 0.04) {
  let seed = 1337;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 1 + rng() * 3.2;
    ctx.fillStyle = rng() > 0.4 ? `rgba(0,0,0,${dark * rng()})` : `rgba(210,195,165,${light * rng()})`;
    ctx.fillRect(x, y, r, r);
  }
}

function upload(gl, canvas) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex;
}

export function createTextures(gl) {
  // 1. Aged dark wood planks
  const wood = makeCanvas();
  const wctx = wood.getContext("2d");
  wctx.fillStyle = "#4b3523";
  wctx.fillRect(0, 0, 256, 256);
  for (let row = 0; row < 6; row++) {
    const y = Math.floor((row * 256) / 6);
    const h = Math.ceil(256 / 6);
    const shade = 64 + ((row * 19) % 24);
    wctx.fillStyle = `rgb(${shade}, ${Math.floor(shade * 0.68)}, ${Math.floor(shade * 0.44)})`;
    wctx.fillRect(0, y, 256, h - 2);
    wctx.strokeStyle = "rgba(25,14,6,0.45)";
    for (let g = 0; g < 18; g++) {
      wctx.beginPath();
      wctx.moveTo(0, y + (g * h) / 18);
      wctx.bezierCurveTo(85, y + (g * h) / 18 + Math.sin(g) * 3, 170, y + (g * h) / 18 - Math.cos(g) * 3, 256, y + (g * h) / 18);
      wctx.stroke();
    }
    wctx.fillStyle = "#160d07";
    wctx.fillRect(0, y + h - 2, 256, 2);
    const joint = ((row * 89) % 200) + 28;
    wctx.fillRect(joint, y, 2, h);
  }
  noiseDots(wctx, 256, 650, 0.22, 0.06);

  // 2. Creaky floorboard accent (slightly warped, darker seams)
  const creak = makeCanvas();
  const cctx = creak.getContext("2d");
  cctx.drawImage(wood, 0, 0);
  cctx.fillStyle = "rgba(90, 22, 12, 0.22)";
  cctx.fillRect(0, 0, 256, 256);
  cctx.strokeStyle = "rgba(10, 6, 4, 0.7)";
  cctx.lineWidth = 3;
  cctx.beginPath(); cctx.moveTo(10, 42); cctx.lineTo(190, 86); cctx.stroke();
  cctx.beginPath(); cctx.moveTo(60, 180); cctx.lineTo(240, 148); cctx.stroke();

  // 3. Stained vintage wallpaper
  const wall = makeCanvas();
  const pctx = wall.getContext("2d");
  pctx.fillStyle = "#5c5742";
  pctx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 32) {
    pctx.fillStyle = "rgba(42,38,26,0.34)";
    pctx.fillRect(x, 0, 14, 256);
    pctx.fillStyle = "rgba(130,122,90,0.16)";
    pctx.fillRect(x + 14, 0, 4, 256);
  }
  // Damp wainscoting & bottom grime
  const grad = pctx.createLinearGradient(0, 180, 0, 256);
  grad.addColorStop(0, "rgba(25,20,14,0)");
  grad.addColorStop(1, "rgba(20,15,10,0.72)");
  pctx.fillStyle = grad;
  pctx.fillRect(0, 180, 256, 76);
  pctx.fillStyle = "#312419";
  pctx.fillRect(0, 212, 256, 44);
  pctx.fillStyle = "#20160f";
  pctx.fillRect(0, 208, 256, 6);
  // Water stains
  pctx.fillStyle = "rgba(38,30,18,0.35)";
  pctx.beginPath(); pctx.ellipse(64, 48, 34, 52, 0.2, 0, Math.PI * 2); pctx.fill();
  pctx.beginPath(); pctx.ellipse(196, 120, 28, 60, -0.1, 0, Math.PI * 2); pctx.fill();
  noiseDots(pctx, 256, 700, 0.16, 0.05);

  // 4. Cracked workshop concrete
  const concrete = makeCanvas();
  const kctx = concrete.getContext("2d");
  kctx.fillStyle = "#4c5153";
  kctx.fillRect(0, 0, 256, 256);
  noiseDots(kctx, 256, 1400, 0.22, 0.09);
  kctx.strokeStyle = "rgba(18,20,22,0.55)";
  kctx.lineWidth = 2;
  kctx.beginPath(); kctx.moveTo(20, 10); kctx.lineTo(78, 92); kctx.lineTo(118, 165); kctx.lineTo(96, 240); kctx.stroke();

  // 5. Faded checkered bathroom tile
  const tile = makeCanvas();
  const tctx = tile.getContext("2d");
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      tctx.fillStyle = (x + y) % 2 === 0 ? "#858a80" : "#3a403d";
      tctx.fillRect(x * 32, y * 32, 32, 32);
      tctx.strokeStyle = "rgba(15,18,16,0.6)";
      tctx.strokeRect(x * 32, y * 32, 32, 32);
    }
  }
  noiseDots(tctx, 256, 650, 0.2, 0.06);

  // 6. Heavy wooden door with iron panels
  const door = makeCanvas();
  const dctx = door.getContext("2d");
  dctx.fillStyle = "#4a2e1b";
  dctx.fillRect(0, 0, 256, 256);
  dctx.fillStyle = "#362012";
  dctx.fillRect(28, 22, 86, 98);
  dctx.fillRect(142, 22, 86, 98);
  dctx.fillRect(28, 138, 86, 98);
  dctx.fillRect(142, 138, 86, 98);
  dctx.strokeStyle = "#1c1008";
  dctx.lineWidth = 6;
  dctx.strokeRect(28, 22, 86, 98);
  dctx.strokeRect(142, 22, 86, 98);
  dctx.strokeRect(28, 138, 86, 98);
  dctx.strokeRect(142, 138, 86, 98);
  // Brass doorknob
  dctx.fillStyle = "#b89535";
  dctx.beginPath(); dctx.arc(214, 130, 10, 0, Math.PI * 2); dctx.fill();
  noiseDots(dctx, 256, 500, 0.18, 0.04);

  // 7. Plaster ceiling
  const ceil = makeCanvas();
  const lctx = ceil.getContext("2d");
  lctx.fillStyle = "#3d3931";
  lctx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 64) {
    lctx.fillStyle = "rgba(18,14,10,0.45)";
    lctx.fillRect(x, 0, 6, 256);
  }
  noiseDots(lctx, 256, 650, 0.2, 0.05);

  // 8. Solid white pixel for untextured tinted geometry
  const white = makeCanvas(4);
  const wx = white.getContext("2d");
  wx.fillStyle = "#fff";
  wx.fillRect(0, 0, 4, 4);

  return {
    wood: upload(gl, wood),
    creak: upload(gl, creak),
    wall: upload(gl, wall),
    concrete: upload(gl, concrete),
    tile: upload(gl, tile),
    door: upload(gl, door),
    ceil: upload(gl, ceil),
    white: upload(gl, white),
  };
}
