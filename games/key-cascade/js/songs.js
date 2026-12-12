/* 曲库：与 musicGame.html 的「内置曲库」同一批 15 首。
 *
 * 这些曲目只有音频/MV，没有现成谱面；进游戏前会下载音频、解码并检测起音，
 * 再生成下落音符（见 chart.js）。这里只存元信息和地址。 */

export const TRACKS = [
  {
    id: 'heart-link',
    title: '心的连接',
    artist: '2233＆洛天依',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/ixiIK4hi2yri',
  },
  {
    id: 'senbonzakura',
    title: '千本樱（纯音乐版）',
    artist: '初音ミク 等',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iZQoC4hi38ab',
  },
  {
    id: 'butterfly',
    title: '蝴蝶',
    artist: '洛天依',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iWWVI4hi35mf',
  },
  {
    id: 'hello-world',
    title: '你好，世界',
    artist: '徵羽摩柯',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iaLYj4hi339a',
  },
  {
    id: 'blade-chunqiu',
    title: '刀剑春秋',
    artist: '言和',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/imWb14hi36mb',
  },
  {
    id: 'summer-again',
    title: '夏至又至',
    artist: '洛天依',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/io0N84hi2vle',
  },
  {
    id: 'star-sea',
    title: '星降之海',
    artist: '超时空辉夜姬',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iKL0n4hi2wba',
  },
  {
    id: 'summer-goodbye',
    title: '为什么夏天总是属于离别',
    artist: '洛天依',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/idGTe4hi2zvi',
  },
  {
    id: 'god-drift',
    title: '神的随波逐流',
    artist: '初音未来、镜音、GUMI',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/inrmo4hi31gf',
  },
  {
    id: 'princess-live',
    title: '世界第一的公主殿下（现场版）',
    artist: '初音ミク',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iB4vx4hi32af',
  },
  {
    id: 'leek-song',
    title: '甩葱歌',
    artist: '初音ミク',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iuFj34hi32je',
  },
  {
    id: 'princess-kaguya',
    title: '世界第一的公主殿下（辉夜姬版）',
    artist: '超时空辉夜姬',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/ipOwB4hi34pc',
  },
  {
    id: 'pinky-promise',
    title: '勾指起誓',
    artist: '洛天依',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iz7IY4hi377c',
  },
  {
    id: 'prosperous-song',
    title: '繁华唱遍',
    artist: '乐正绫',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iTIZS4hi37te',
  },
  {
    id: 'lugao-anthem',
    title: '鲁高校歌',
    artist: '鲁高',
    url: 'https://lz.qaiu.top/parser?url=https://wwbph.lanzoul.com/iZCZz4hi2veh',
  },
];

export function trackById(id) {
  return TRACKS.find((t) => t.id === id) || TRACKS[0];
}
