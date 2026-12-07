// GitHub：仓库（README 作为正文）与 issue / PR（首条正文）。
NoteClipper.register({
  id: 'github',
  name: 'GitHub',
  app: 'github',
  hosts: ['github.com'],
  permissions: [],
  capabilities: { clip: true, extract: 'article', images: false, sync: false },
  clip: {
    extract(doc, loc) {
      const { dom } = NoteClipper;
      const parts = loc.pathname.split('/').filter(Boolean);
      const issue = loc.pathname.match(/^\/([^/]+)\/([^/]+)\/(issues|pull|discussions)\/(\d+)/);
      if (issue) {
        return {
          kind: 'article',
          url: `https://github.com/${issue[1]}/${issue[2]}/${issue[3]}/${issue[4]}`,
          title: `${issue[1]}/${issue[2]}#${issue[4]} ${dom.text(doc, ['.js-issue-title', 'bdi.markdown-title', '[data-testid="issue-title"]']) || ''}`.trim(),
          author: dom.text(doc, ['.timeline-comment-header .author', 'a.author', '[data-testid="issue-body-header-author"]']),
          site: 'GitHub',
          published_at: NoteClipper.toIso(dom.attr(doc, ['relative-time'], 'datetime')),
          contentRoot: dom.el(doc, ['.js-comment-body', '[data-testid="issue-body"] .markdown-body', '.markdown-body']),
        };
      }
      if (parts.length >= 2) {
        const repo = `${parts[0]}/${parts[1]}`;
        const about = dom.text(doc, ['.BorderGrid-cell p.f4', '[itemprop="about"]']) || dom.meta(doc, 'description');
        return {
          kind: 'article',
          url: parts.length === 2 ? `https://github.com/${repo}` : undefined,
          title: about ? `${repo}：${about}` : repo,
          author: parts[0],
          site: 'GitHub',
          image: dom.meta(doc, 'og:image'),
          description: about,
          contentRoot: dom.el(doc, ['#readme article', 'article.markdown-body']),
        };
      }
      return { site: 'GitHub' };
    },
  },
});
