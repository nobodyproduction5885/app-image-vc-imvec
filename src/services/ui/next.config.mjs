export default {
  reactStrictMode: true,
  transpilePackages: ['@imagevc/editor-ui'],
  webpack(config) {
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.js'],
    };
    return config;
  },
};
