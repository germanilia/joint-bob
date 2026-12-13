export function modelOrder(entries = [], catalogue = []) {
  const box = document.createElement("div");
  box.className = "model-order";
  const list = document.createElement("div");
  const add = document.createElement("button");
  add.type = "button";
  add.className = "ghost compact";
  add.textContent = "Add preferred model";
  add.onclick = () => { entries.push({provider:"",modelId:""}); render(); list.lastChild.querySelector("input").focus(); };
  const suggestions = document.createElement("datalist");
  suggestions.id = "order-"+crypto.randomUUID();
  for (const m of catalogue) suggestions.append(new Option(m.label || m.id,m.provider+"/"+(m.id ?? m.modelId)));
  const render = () => {
    list.replaceChildren();
    entries.forEach((entry,index)=>{
      const row = document.createElement("div");
      row.className = "pool-member-editor";
      const input = document.createElement("input");
      input.placeholder = "provider/model";
      input.setAttribute("aria-label","Model "+(index+1));
      input.setAttribute("list",suggestions.id);
      input.value = entry.provider ? entry.provider+"/"+entry.modelId : "";
      input.oninput = () => {
        const [provider,...model] = input.value.trim().split("/");
        entry.provider=provider;
        entry.modelId=model.join("/");
      };
      const reasoning = document.createElement("select");
      reasoning.setAttribute("aria-label","Reasoning");
      for (const level of ["","default","off","minimal","low","medium","high","xhigh","max"]) reasoning.add(new Option(level||"Inherit",level));
      reasoning.value = entry.reasoning ?? "";
      reasoning.onchange=()=>{ if(reasoning.value) entry.reasoning=reasoning.value; else delete entry.reasoning; };
      row.append(input,reasoning);
      for (const [label,delta] of [["↑",-1],["↓",1],["Remove",0]]) {
        const button = document.createElement("button");
        button.textContent=label;
        button.type="button";
        button.className="ghost compact";
        button.disabled = !entries[index+delta];
        button.onclick=()=>{
          entries.splice(index,1);
          if(delta) entries.splice(index+delta,0,entry);
          render();
        };
        row.append(button);
      }
      list.append(row);
    });
  };
  box.append(suggestions,list,add);
  render();
  return box;
}
