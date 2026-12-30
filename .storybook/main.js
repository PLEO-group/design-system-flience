const config = {
  stories: [
    '../storybook/**/*.mdx',
    '../storybook/**/*.stories.@(js|jsx|mjs|ts|tsx)',
  ],
  addons: [
    '@storybook/addon-links',
    '@storybook/addon-docs',
  ],
  staticDirs: ['../dist', '../storybook/public'],
  framework: {
    name: '@storybook/react-vite',
    options: {},
  },
};

export default config;
