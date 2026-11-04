const version = '0.2.6';
const download = `/download/meme-clipboard-extension.zip?v=${version}`;
const link = document.querySelector('.download-button');
const inline = document.querySelector('.inline-download');
if (link) link.href = download;
if (inline) inline.href = download;
for (const element of document.querySelectorAll('[data-version]')) element.textContent = `v${version}`;

const chart = document.querySelector('#activity-chart');
if (chart) {
  const points = [18, 27, 24, 38, 34, 51, 47, 64, 59, 76, 70, 84];
  const width = 720;
  const height = 180;
  const max = Math.max(...points);
  const coords = points.map((value, index) => `${(index / (points.length - 1)) * width},${height - (value / max) * 132 - 20}`).join(' ');
  chart.querySelector('[data-line]').setAttribute('points', coords);
  chart.querySelector('[data-area]').setAttribute('d', `M0,${height} L${coords.replaceAll(' ', ' L')} L${width},${height} Z`);
}
