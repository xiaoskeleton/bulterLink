function interfaceLanguageChoices(onChoose){
 const choices=el('div',undefined,'interface-language-choices');
 choices.setAttribute('translate','no');
 for(const [value,label] of [['en','English'],['zh-CN','中文']]){
  const selected=window.interfaceLanguage.language()===value;
  const button=btn(label,()=>onChoose(value),selected?'primary':'setup-secondary');
  button.lang=value;
  button.setAttribute('aria-pressed',String(selected));
  choices.append(button);
 }
 return choices;
}
function interfaceLanguageScreen(main){
 const shell=el('section',undefined,'household-setup setup-language-step');
 const content=el('div',undefined,'setup-content');
 const title=el('h1','Choose your language');
 const chinese=el('p','请选择界面语言');
 chinese.lang='zh-CN';
 chinese.setAttribute('translate','no');
 content.append(title,chinese,interfaceLanguageChoices(async value=>{
  window.interfaceLanguage.choose(value);
  await render({force:true});
 }));
 shell.append(content);
 main.append(shell);
}
function interfaceLanguageSettings(){
 const dialog=modal('界面语言');
 dialog.append(interfaceLanguageChoices(async value=>{
  window.interfaceLanguage.choose(value);
  dialog.remove();
  await render({force:true});
 }));
}
