const { chromium } = require('playwright');
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

const HANDLE = 'justitofitt';
const ASSETS_DIR = path.join(__dirname, 'assets');

if (!fs.existsSync(ASSETS_DIR)) fs.mkdirSync(ASSETS_DIR, { recursive: true });

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const protocol = url.startsWith('https') ? https : http;
    protocol.get(url, res => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        file.close();
        return downloadFile(res.headers.location, dest).then(resolve).catch(reject);
      }
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', err => {
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

(async () => {
  console.log('🚀 Iniciando scraping de @' + HANDLE + '...');

  const browser = await chromium.launch({
    headless: false,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled']
  });

  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 900 },
    locale: 'es-ES',
    extraHTTPHeaders: { 'Accept-Language': 'es-ES,es;q=0.9' }
  });

  const page = await context.newPage();

  // Bloquear recursos innecesarios para ir más rápido
  await page.route('**/*.{woff,woff2,ttf}', route => route.abort());

  console.log('📱 Abriendo Instagram...');
  await page.goto(`https://www.instagram.com/${HANDLE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });

  // Cerrar popups de cookies/login si aparecen
  await page.waitForTimeout(3000);

  // Cerrar modal de "Iniciar sesión" si aparece
  try {
    const closeBtn = page.locator('[aria-label="Cerrar"]').first();
    if (await closeBtn.isVisible({ timeout: 3000 })) {
      await closeBtn.click();
      await page.waitForTimeout(1000);
    }
  } catch {}

  // Cerrar cookie banner
  try {
    const cookieBtn = page.getByRole('button', { name: /Permitir.*cookies|Accept|Aceptar/i }).first();
    if (await cookieBtn.isVisible({ timeout: 2000 })) {
      await cookieBtn.click();
      await page.waitForTimeout(1000);
    }
  } catch {}

  console.log('⏳ Esperando datos del perfil...');
  await page.waitForTimeout(4000);

  // Extraer datos del perfil desde la página
  const profileData = await page.evaluate(() => {
    const data = {};

    // Nombre
    const titleEl = document.querySelector('title');
    if (titleEl) {
      const match = titleEl.textContent.match(/^(.+?)\s*\(/);
      if (match) data.fullName = match[1].trim();
    }

    // Bio y stats desde elementos del DOM
    const spans = Array.from(document.querySelectorAll('span'));
    const headers = Array.from(document.querySelectorAll('h1, h2'));

    for (const h of headers) {
      if (h.textContent.trim().length > 1 && h.textContent.trim().length < 60) {
        data.fullName = h.textContent.trim();
        break;
      }
    }

    // Foto de perfil
    const profileImg = document.querySelector('img[alt*="foto de perfil"], img[alt*="profile picture"], header img');
    if (profileImg) data.profilePicUrl = profileImg.src;

    // Stats (seguidores, siguiendo, posts)
    const statItems = document.querySelectorAll('ul li, header ul li');
    const stats = [];
    for (const item of statItems) {
      const text = item.textContent.trim();
      stats.push(text);
    }
    data.statsRaw = stats;

    // Bio
    const bioSection = document.querySelector('header section div span, ._aa_- span');
    if (bioSection) data.bio = bioSection.textContent.trim();

    // Intentar extraer de window._sharedData o similar
    const scripts = Array.from(document.querySelectorAll('script[type="application/json"]'));
    for (const s of scripts) {
      try {
        const json = JSON.parse(s.textContent);
        const str = JSON.stringify(json);
        if (str.includes('edge_followed_by') || str.includes('biography')) {
          data.jsonData = str.substring(0, 5000);
          break;
        }
      } catch {}
    }

    return data;
  });

  console.log('📊 Datos extraídos:', JSON.stringify(profileData, null, 2));

  // Screenshot para debug
  await page.screenshot({ path: path.join(ASSETS_DIR, 'instagram-profile.png'), fullPage: false });
  console.log('📸 Screenshot guardado en assets/instagram-profile.png');

  // Descargar foto de perfil
  if (profileData.profilePicUrl) {
    console.log('⬇️ Descargando foto de perfil...');
    try {
      await downloadFile(profileData.profilePicUrl, path.join(ASSETS_DIR, 'profile-pic.jpg'));
      console.log('✅ Foto de perfil guardada en assets/profile-pic.jpg');
    } catch (e) {
      console.log('⚠️ No se pudo descargar la foto:', e.message);
    }
  }

  // Intentar obtener las fotos del grid
  console.log('🖼️ Buscando fotos del grid...');
  const postImages = await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('article img, main img'));
    return imgs
      .filter(img => img.src && img.src.includes('instagram') && img.width > 100)
      .slice(0, 9)
      .map(img => ({ src: img.src, alt: img.alt }));
  });

  console.log(`📷 Encontradas ${postImages.length} fotos en el grid`);

  // Descargar fotos del grid
  const downloadedPhotos = [];
  for (let i = 0; i < postImages.length; i++) {
    const img = postImages[i];
    const filename = `post-${i + 1}.jpg`;
    const filepath = path.join(ASSETS_DIR, filename);
    try {
      await downloadFile(img.src, filepath);
      downloadedPhotos.push({ filename, alt: img.alt });
      console.log(`✅ Foto ${i + 1} descargada`);
    } catch (e) {
      console.log(`⚠️ No se pudo descargar foto ${i + 1}:`, e.message);
    }
  }

  // Guardar resultado
  const result = {
    handle: HANDLE,
    fullName: profileData.fullName || 'Justo Heritier',
    bio: profileData.bio || 'Coach online y presencial',
    statsRaw: profileData.statsRaw,
    profilePicSaved: fs.existsSync(path.join(ASSETS_DIR, 'profile-pic.jpg')),
    photos: downloadedPhotos,
    scrapedAt: new Date().toISOString()
  };

  fs.writeFileSync(path.join(__dirname, 'instagram-data.json'), JSON.stringify(result, null, 2));
  console.log('\n✅ Datos guardados en instagram-data.json');
  console.log('📁 Fotos guardadas en assets/');

  await browser.close();
  console.log('\n🎉 Scraping completado!');
})();
