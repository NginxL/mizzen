module.exports = {
  title: "Archive Fixture",
  presets: [
    [
      "@docusaurus/preset-classic",
      {
        docs: {
          path: "docs",
          routeBasePath: "docs",
          lastVersion: "2.0",
          versions: {
            "2.0": { banner: "none" },
            "1.0": { banner: "unmaintained" },
            current: { banner: "unreleased" },
          },
        },
      },
    ],
  ],
};
