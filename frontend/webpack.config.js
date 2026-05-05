const path = require("path");
const CopyPlugin = require("copy-webpack-plugin");
const webpack = require("webpack");
const dotenv = require("dotenv");

module.exports = (env, argv) => {
  // Load .env.production for production builds, .env otherwise (dev/watch).
  const envFile = argv.mode === "production" ? ".env.production" : ".env";
  const parsed = dotenv.config({ path: path.resolve(__dirname, envFile) }).parsed || {};
  const defines = Object.fromEntries(
    Object.entries(parsed).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])
  );

  return {
  entry: {
    sidepanel: "./src/sidepanel.tsx",
    background: "./src/background.ts",
    content: "./src/content/content-script.ts",
  },
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "[name].js",
    clean: true,
  },
  resolve: {
    extensions: [".tsx", ".ts", ".js"],
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        use: "ts-loader",
        exclude: /node_modules/,
      },
      {
        test: /\.css$/,
        use: ["style-loader", "css-loader"],
      },
    ],
  },
  plugins: [
    new CopyPlugin({
      patterns: [{ from: "public", to: "." }],
    }),
    new webpack.DefinePlugin(defines),
  ],
  };
};
