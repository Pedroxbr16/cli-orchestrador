export function terminalTheme(chalk) {
  const light = ['7', '15'].includes(process.env.COLORFGBG?.split(';').at(-1));
  const accent = chalk.level >= 2 ? chalk.hex(light ? '#973E28' : '#E39679') : chalk.yellow;
  const activity = chalk.level >= 2 ? chalk.hex(light ? '#275F94' : '#8CB6E0') : chalk.cyan;
  return { accent, activity, focus: (text) => accent.bold.inverse(text) };
}
