/** 油猴脚本的命名空间，正式包和本地开发加载器共用。 */
export const USERSCRIPT_NAMESPACE = 'https://95chong.cn/';

/** 油猴脚本要注入的游戏页面。 */
export const USERSCRIPT_MATCHES = [
  '*://game.4399iw2.com/yxsgs/*',
  '*://my.4399.com/yxsgs/*',
  '*://*.sanguosha.com/*',
  '*://web.kuaiwan.com/kwsgsn/*',
  '*://wan.baidu.com/microend?gameId=19793595*',
  '*://www.7k7k.com/special/sgs/?*',
  '*://playgame.iqiyi.com/login/iframe_page_web/top?game_id=146'
];

/** 上面范围里不注入的页面，例如小游戏、网页新杀，以及十周年页面和它的独立域名。 */
export const USERSCRIPT_EXCLUDES = [
  'https://game.4399iw2.com/yxxsgs/*',
  '*://*.sanguosha.com/10/*',
  '*://*.sanguosha.com/10th/*',
  // 十周年官网是 x.sanguosha.com，点登录会打开 /login/x/，登录成功后再跳到另外两个域名。
  '*://x.sanguosha.com/*',
  '*://*.sanguosha.com/login/x/*',
  '*://10th.sanguosha.com/*',
  '*://10th-web-login2.sanguosha.com/*',
  '*://10th-login-web.sanguosha.com/*',
  '*://*.sanguosha.com/x/*',
  '*://*.sanguosha.com/220/miniGame/*',
  'https://wan.baidu.com/*gameId=19793616*',
  '*://h5.7k7k.com/web/H5GAMES.html?gid=960982bec2f555de44ea43ca8a7ef418/*',
  '*://qqgame.qq.com/webappframe/?appid=10951',
  '*://s118.app1107877410.qqopenapp.com/pc/qqLobby_index.php*'
];

/** 本地开发加载器在油猴里的名字，和打包出来的开发版脚本区分开。 */
export const USERSCRIPT_DEV_LOADER_NAME = 'dev:三国杀小抄-本地加载';

/** 本地开发加载器的安装路径。 */
export const USERSCRIPT_DEV_LOADER_PATH = '/xiaochao-dev-loader.user.js';

/** 油猴用它定期检查加载器升级，版本变化后自动更新，不用手动重装。 */
export const USERSCRIPT_DEV_LOADER_UPDATE_URL = `http://127.0.0.1:5174${USERSCRIPT_DEV_LOADER_PATH}`;
