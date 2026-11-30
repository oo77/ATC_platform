// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: "2025-07-15",
  devtools: { enabled: true },

  // Настройка dev-сервера для доступа извне (включая ngrok)
  devServer: {
    host: "0.0.0.0", // Слушает все сетевые интерфейсы (необходимо для ngrok и доступа по IP)
    port: 3000,
  },

  // Vite конфигурация для ngrok и pdfjs-dist
  vite: {
    server: {
      hmr: {
        // Используем WSS (защищенный WebSocket) для ngrok
        protocol: process.env.NODE_ENV === "development" ? "wss" : "ws",
        // Используем ngrok домен вместо localhost
        host:
          process.env.NGROK_DOMAIN ||
          "charlena-nonarbitrable-eddy.ngrok-free.dev",
        // Порт не указываем, используется стандартный для HTTPS (443)
      },
      allowedHosts: [
        ".ngrok-free.app", // Позволяет любым ngrok доменам
        ".ngrok-free.dev", // Новый формат ngrok
        ".ngrok.io", // Старый формат ngrok
      ],
    },
    // pdfjs-dist используется только на клиенте (браузерный рендеринг PDF)
    optimizeDeps: {
      include: ["pdfjs-dist"],
    },
  },

  css: ["~/assets/css/main.css"],

  postcss: {
    plugins: {
      "@tailwindcss/postcss": {},
    },
  },

  modules: [
    "nuxt-icon",
    // Только dev: WebSocket класса тестирования идёт через dev-прокси Nitro. Если компьютер
    // оборвал соединение (закрыли браузер, пропал Wi-Fi), прокси бросает необработанный
    // ECONNRESET, и Nuxt перезапускает/останавливает весь dev-сервер у всех 20 компьютеров.
    // В production (node .output / PM2) прокси нет, там это не происходит.
    (_options: unknown, nuxt: { options: { dev?: boolean } }) => {
      if (!nuxt.options.dev) return;
      const g = globalThis as { __atcSocketResetGuard?: boolean };
      if (g.__atcSocketResetGuard) return;
      g.__atcSocketResetGuard = true;
      const benign = new Set(["ECONNRESET", "EPIPE", "ECONNABORTED"]);
      const originalEmit = process.emit.bind(process) as (event: string | symbol, ...args: unknown[]) => boolean;
      (process as { emit: unknown }).emit = (event: string | symbol, ...args: unknown[]) => {
        const reason = args[0] as { code?: string } | undefined;
        if (event === "unhandledRejection" && reason?.code && benign.has(reason.code)) return true;
        return originalEmit(event, ...args);
      };
    },
  ],

  app: {
    head: {
      title: "АТЦ - Учебный центр",
      meta: [
        {
          name: "description",
          content: "Платформа управления учебно-тренировочным центром АТЦ",
        },
      ],
      link: [
        {
          rel: "apple-touch-icon",
          sizes: "180x180",
          href: "/apple-touch-icon.png",
        },
        {
          rel: "icon",
          type: "image/png",
          sizes: "32x32",
          href: "/favicon-32x32.png",
        },
        {
          rel: "icon",
          type: "image/png",
          sizes: "16x16",
          href: "/favicon-16x16.png",
        },
        { rel: "manifest", href: "/site.webmanifest" },
      ],
      script: [
        { src: "https://telegram.org/js/telegram-web-app.js" }
      ]
    },
  },

  typescript: {
    strict: true,
  },

  components: [
    {
      path: "~/components",
    },
    {
      path: "~/components/icons",
      prefix: "Icons", // Иконки доступны с префиксом Icons (IconsPlusIcon, IconsUserGroupIcon и т.д.)
    },
  ],

  nitro: {
    // Пресет для деплоя
    // По умолчанию: node-server (для Ahost, VPS, PM2)
    // Для Netlify: установите NITRO_PRESET=netlify
    preset: "node-server",

    // CORS - Allow integration endpoints from any origin
    routeRules: {
      "/api/integration/**": {
        cors: {
          origin: "*",
          methods: ["GET", "OPTIONS"],
          headers: ["Authorization", "Content-Type", "X-Requested-With"],
        },
      },
    },

    esbuild: {
      options: {
        target: "esnext",
      },
    },
    rollupConfig: {
      output: {
        format: "esm",
      },
    },
    // Исключаем из бандлинга: нативные модули и тяжёлые ESM-пакеты
    externals: {
      external: ["xlsx", "@pdf-lib/fontkit"],
    },
    // Cron задачи
    experimental: {
      tasks: true,
      // WebSocket (crossws): класс тестирования — компьютеры по IP и авто-вход в тест
      websocket: true,
    },
    scheduledTasks: {
      "0 * * * *": ["check-deadlines"],
      // Автозавершение тестов, у которых вышло время (если вкладку закрыли)
      "* * * * *": ["expire-exam-sessions"],
    },
    // Добавляем сертификаты как серверные ассеты
    serverAssets: [
      {
        baseName: "certs",
        dir: "server/certs",
      },
    ],
    // Раздача папки storage как статических файлов
    publicAssets: [
      {
        dir: "storage",
        baseURL: "/storage",
        maxAge: 60 * 60 * 24 * 7, // 7 дней кэширования
      },
    ],
  },
});
