/**
 * Finds sentences in which the owner asks for something that holds beyond the task at hand.
 * Agents are told to write those down as rules and sometimes forget. This only notices that
 * something may have been forgotten; whether it is a rule is for the agent and the owner to say.
 */

const MAX_SENTENCES = 5;
const MAX_CHARS = 200;

/** Instructions PlanLens wrote itself, handed to the agent as if someone had typed them. */
const OWN_PROMPT_RE = /^\s*# PlanLens /;

/** Code, quotes and pasted blocks are material, not something the owner says. */
const MATERIAL_RES = [
  /```[\s\S]*?(?:```|$)/g,
  /<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1>/gi,
  /^\s*>.*$/gm,
];

/** After these, "以后" means "after": "登录以后" is "after logging in". */
const DONE_VERBS =
  "登录|登陆|上线|保存|提交|发布|部署|注册|支付|付款|下单|点击|打开|关闭|删除|安装|升级|合并|审核|通过|结束|完成|启动|刷新|重启|切换|确认|取消";

const STANDING_RES = [
  /(?:^|[，,、：:\s“"（(你们请住得望求且]|所以|因此|那么?|但是?|不过|还有|另外|总之)(?:从今)?以后(?!再|可能|会|还会)/,
  /以后(?:都|一律|必须|禁止|统一|默认|全部|每次|千万|务必|凡是|所有|任何)/,
  new RegExp(`(?<![完好了过成天年月周时钟]|${DONE_VERBS})以后(?:不|别|要|只|就|得|请|尽量)`),
  /今后|(?<![从由])往后(?:都|不|别|要|只|一律)|从现在(?:起|开始)(?!到|至)|从此(?!处|文件|目录)|一律|严禁|禁止/,
  /(?:永远|始终)(?:都)?(?:不要|不能|不许|不准|别|要|用|使用|保持|只)/,
  /(?:不要|别|不许|不准|不得)再/,
  // "每次都会报错" describes a fault, "每次都要测试" asks for something.
  /每次.{0,20}(?:都(?!会|是|报|出|失败|卡|没|不|变|显示|弹)|都?不(?:要|能|许|准)|必须|要(?!等)|得)/,
  /(?:所有|任何|凡是|只要).{0,20}(?:都要|都得|都用|都按|都别|都不(?:要|能|许|准|用)|必须|一律|不许|不准|不能|不得)/,
  /统一(?:用|使用|采用|改成|叫|写)/,
  /^记住(?!密码|账号|登录|用户)/,
  /\b(?:from now on|from here on|going forward)\b/i,
  // "The build always fails" describes a fault, "always use pnpm" asks for something.
  /(?:^|[,;:]\s*|\b(?:please|should|must|you|we|and|but|to|also) )(?:always|never)\b/i,
  /\b(?:every|each) time (?:you|we)\b|\bwhenever you\b/i,
  /\b(?:we|you) no longer\b/i,
  /\bin (?:the )?future\b/i,
  /\b(?:don't|do not)\b.{0,60}\b(?:again|any ?more)\b|\b(?:don't|do not) ever\b|\bstop \w+ing\b/i,
  /\b(?:before|after) (?:every|each|any)\b/i,
];

const ONCE_RE = /这次|这回|本次|今天/;
const LASTING_RE = /以后|今后|永远|每次|from now on|going forward/i;
const WHY_RE = /为什么|怎么回事|\bwhy\b/i;
/** A question asks for an answer, unless it is a polite way to ask for a change. */
const QUESTION_RE = /[?？]$|[吗呢]$/;
const POLITE_RE = /能不能|可不可以|能否|可否|请|\b(?:can|could|would|will) you\b|\bplease\b/i;
/** Words the owner repeats from a page or from somebody else. */
const REPEATED_RE = /“[^”]*(?:”|$)|「[^」]*」|"[^"]*"/g;

function isStanding(sentence: string): boolean {
  const own = sentence.replace(/’/g, "'").replace(REPEATED_RE, "“”");
  if (!STANDING_RES.some((pattern) => pattern.test(own))) return false;
  if ((ONCE_RE.test(own) || WHY_RE.test(own)) && !LASTING_RE.test(own)) return false;
  return !QUESTION_RE.test(own) || POLITE_RE.test(own);
}

export const splitSentences = (text: string): string[] =>
  (text.match(/(?:[^\n。！？!?；;.]|\.(?!\s|$))+[。！？!?；;.]?/g) ?? []).map((sentence) =>
    sentence.replace(/^[\s\-*•\d.、)）]+(?=\S)/, "").trim(),
  );

/** Nobody types more than that. What is longer holds a paste, with the owner's words around it. */
const MAX_TYPED = 20_000;

/** What the owner typed, without what was pasted. Empty for what PlanLens or the terminal wrote. */
export function typedWords(prompt: string): string {
  if (OWN_PROMPT_RE.test(prompt)) return "";
  const half = MAX_TYPED / 2;
  const said =
    prompt.length > MAX_TYPED ? `${prompt.slice(0, half)}\n${prompt.slice(-half)}` : prompt;
  return MATERIAL_RES.reduce((text, pattern) => text.replace(pattern, "\n"), said);
}

export function findStandingRequests(prompt: string): string[] {
  const found = splitSentences(typedWords(prompt))
    .filter(isStanding)
    .map((sentence) => {
      const chars = Array.from(sentence);
      return chars.length > MAX_CHARS ? `${chars.slice(0, MAX_CHARS - 1).join("")}…` : sentence;
    });
  return Array.from(new Set(found)).slice(0, MAX_SENTENCES);
}
