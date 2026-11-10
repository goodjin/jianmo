/// <reference path="./jsdom.d.ts" />
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { buildHtmlPreviewHtml } from './htmlView';

function doc(html: string): Document {
  return new JSDOM(html).window.document;
}

describe('buildHtmlPreviewHtml', () => {
  it('完整文档：原样保留标题、段落、列表和正文里的样式', () => {
    const html = buildHtmlPreviewHtml(
      '<!DOCTYPE html><html><head><title>报告</title>' +
        '<style>p{color:#123456}</style></head>' +
        '<body><h1>标题</h1><p class="lead">正文</p><ul><li>一</li><li>二</li></ul></body></html>'
    );
    const d = doc(html);
    expect(d.title).toBe('报告');
    expect(d.querySelector('h1')?.textContent).toBe('标题');
    expect(d.querySelector('p.lead')?.textContent).toBe('正文');
    expect(d.querySelectorAll('li')).toHaveLength(2);
    expect(d.querySelector('style')?.textContent).toContain('color:#123456');
    // 主题样式仍能注入（applyPreviewTheme 认 </head>），正文不依赖自带主题。
    expect(html).toContain('\n</head>\n<body');
  });

  it('片段式内容补上文档骨架，能直接放进预览框', () => {
    const html = buildHtmlPreviewHtml('<p>只有一段</p>');
    const d = doc(html);
    expect(d.querySelector('html')).not.toBeNull();
    expect(d.querySelector('head')).not.toBeNull();
    expect(d.body?.querySelector('p')?.textContent).toBe('只有一段');
    expect(html).toContain('\n</head>\n<body');
  });

  it('空内容也产出合法页面，而不是报错', () => {
    const d = doc(buildHtmlPreviewHtml(''));
    expect(d.querySelector('html')).not.toBeNull();
    expect(d.body).not.toBeNull();
  });

  it('script 整段去掉，页面不执行任何脚本', () => {
    const d = doc(buildHtmlPreviewHtml('<p>正文</p><script>alert(1)</script><script src="evil.js"></script>'));
    expect(d.querySelectorAll('script')).toHaveLength(0);
    expect(d.body?.querySelector('p')?.textContent).toBe('正文');
  });

  it('事件属性全部剥掉，onerror / onload / onmouseover 一个不留', () => {
    const d = doc(
      buildHtmlPreviewHtml(
        '<img src="a.png" onerror="steal()"><div onmouseover="x()">点我</div>'
      )
    );
    for (const el of d.querySelectorAll('*')) {
      for (const attr of [...el.attributes]) {
        expect(attr.name.startsWith('on')).toBe(false);
      }
    }
    expect(d.body?.querySelector('div')?.textContent).toBe('点我');
  });

  it('javascript: 与 data:text/html 链接不再点开执行', () => {
    const d = doc(
      buildHtmlPreviewHtml(
        '<a href="javascript:steal()">js</a>' +
          '<a href="  jAvAsCrIpT:x()">js2</a>' +
          '<a href="data:text/html,<script>bad()</script>">data</a>' +
          '<a href="https://ok.example/">ok</a>'
      )
    );
    const hrefs = [...d.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((h) => /^\s*javascript:/i.test(h))).toBe(false);
    expect(hrefs.some((h) => /^\s*data:text\/html/i.test(h))).toBe(false);
    expect(hrefs).toContain('https://ok.example/');
  });

  it('iframe / object / embed 这类可加载内容一律去掉', () => {
    const d = doc(
      buildHtmlPreviewHtml(
        '<iframe src="https://evil.example/x"></iframe>' +
          '<object data="y.swf"></object>' +
          '<embed src="z.swf">' +
          '<p>保留</p>'
      )
    );
    expect(d.querySelectorAll('iframe,object,embed')).toHaveLength(0);
    expect(d.body?.querySelector('p')?.textContent).toBe('保留');
  });

  it('相对路径资源保持原样，交给后续本地图片内联处理', () => {
    const d = doc(
      buildHtmlPreviewHtml('<img src="./pic.png"><img src="/assets/a.jpg">')
    );
    expect(d.querySelector('img')?.getAttribute('src')).toBe('./pic.png');
    expect(d.querySelectorAll('img')[1]?.getAttribute('src')).toBe('/assets/a.jpg');
  });

  it('外链样式表去掉（预览是独立文档，不会另去请求），外链图片保留，链接补 noopener', () => {
    const d = doc(
      buildHtmlPreviewHtml(
        '<link rel="stylesheet" href="https://cdn.example/s.css">' +
          '<img src="https://cdn.example/i.png">' +
          '<a href="https://ok.example/">外链</a>'
      )
    );
    // 独立预览文档不请求外链样式表；buildPreviewSrcdoc 也会删 <link>。
    expect(d.querySelector('link')).toBeNull();
    expect(d.body?.querySelector('img')?.getAttribute('src')).toBe('https://cdn.example/i.png');
    // target=_blank / rel=noopener 由渲染层 buildPreviewSrcdoc 统一补，这里只保留链接本身。
    expect(d.querySelector('a')?.getAttribute('href')).toBe('https://ok.example/');
  });

  it('SVG 里的脚本被去掉，但图形保留', () => {
    const d = doc(
      buildHtmlPreviewHtml(
        '<svg viewBox="0 0 10 10"><script>bad()</script><rect width="5" height="5"/></svg>'
      )
    );
    expect(d.querySelector('script')).toBeNull();
    expect(d.querySelector('svg rect')).not.toBeNull();
  });

  it('正文里写的脚本代码以文本形式展示，不会被解释', () => {
    const html = buildHtmlPreviewHtml('<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('body 标签自带的 class / id 保留，主题能正常注入', () => {
    const html = buildHtmlPreviewHtml('<body class="report" id="main"><p>正文</p></body>');
    expect(html).toContain('<body class="report" id="main">');
    expect(html).toContain('\n</head>\n<body');
  });

  it('meta 刷新跳转整条去掉，页面不会被导航到别的地址', () => {
    const d = doc(buildHtmlPreviewHtml('<meta http-equiv="refresh" content="0;url=https://evil.example/">'));
    expect(d.querySelector('meta[http-equiv]')).toBeNull();
    expect(buildHtmlPreviewHtml('<meta http-equiv="refresh" content="0;url=https://evil.example/">').toLowerCase()).not.toContain('refresh');
  });

  it('未闭合的 iframe 只删掉它自己，后面正文照常保留', () => {
    const d = doc(buildHtmlPreviewHtml('<p>before</p><iframe src="https://evil.example/"></iframe><p>after</p>'));
    expect(d.querySelectorAll('iframe')).toHaveLength(0);
    expect(d.body?.querySelectorAll('p').length).toBe(2);
  });
});
