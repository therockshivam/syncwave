/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  basePath: "/syncwave",
  serverExternalPackages: ["youtube-dl-exec"],
};

export default nextConfig;
