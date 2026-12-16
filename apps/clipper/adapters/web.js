// 通用网页（个人网站、博客等）：只做单页收藏，正文用 Readability 提取。字段由 content/extract.js 的通用规则读取。
NoteClipper.register({
  id: 'web',
  name: '通用网页', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
  app: 'web',
  hosts: [],
  permissions: [],
  capabilities: { clip: true, extract: 'auto', images: true, sync: false },
  clip: {
    extract() {
      return {};
    },
  },
});
