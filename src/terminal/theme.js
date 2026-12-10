export function terminalTheme(chalk) {
  const light = ['7', '15'].includes(process.env.COLORFGBG?.split(';').at(-1));
  const accent = chalk.level >= 2 ? chalk.hex(light ? '#275F94' : '#79A9D9') : chalk.cyan;
  const activity = chalk.level >= 2 ? chalk.hex(light ? '#A74729' : '#D88969') : chalk.yellow;
  return { accent, activity, focus: (text) => accent.bold.inverse(text) };
}
