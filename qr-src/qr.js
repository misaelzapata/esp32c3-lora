import jsQR from 'jsqr';
import qrcode from 'qrcode-generator';

export function drawQR(canvas, code) {
  const qr = qrcode(0, 'M');
  qr.addData(code, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const scale = 12;
  canvas.width = canvas.height = (n + 8) * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#072e24';
  for (let y=0; y<n; ++y) {
    for (let x=0; x<n; ++x) {
      if (qr.isDark(y,x)) ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);
    }
  }
}

export function readQR(pixels, width, height) {
  return jsQR(pixels,width,height,{inversionAttempts:'dontInvert'})?.data || '';
}

// Decode the visible square locally, discarding the pixels on every exit.
export function watchQR(video, found, failed) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  let timer, stopped = false;
  function close() {
    stopped = true;
    clearTimeout(timer);
    canvas.width = canvas.height = 0;
  }
  function poll() {
    if (stopped) return;
    if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
      const crop = Math.min(video.videoWidth,video.videoHeight);
      const size = Math.min(640,crop);
      if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
      let text;
      try {
        ctx.drawImage(video,(video.videoWidth-crop)/2,(video.videoHeight-crop)/2,crop,crop,0,0,size,size);
        const pixels = ctx.getImageData(0,0,size,size);
        text = readQR(pixels.data,size,size);
      } catch {
        close();
        failed();
        return;
      }
      if (text) {
        close();
        found(text);
        return;
      }
    }
    timer = setTimeout(poll,140);
  }
  timer = setTimeout(poll,0);
  return close;
}
