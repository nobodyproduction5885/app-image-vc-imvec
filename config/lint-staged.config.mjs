export default {
  '*.{js,jsx,ts,tsx,cts,mts}': ['eslint --max-warnings=0 --fix'],
  '*.{js,jsx,ts,tsx,json,md,yml,yaml}': ['prettier --write', 'secretlint'],
  '*.{env,ini,txt,sh}': ['prettier --write', 'secretlint'],
};
