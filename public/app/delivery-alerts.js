import {api} from "./api.js";

export async function showAlerts() {
  const { options, groups, services, history } = await api("/api/alerts");
  const field = name => document.getElementById("alerts"+name);
  const group = field("Group"), service = field("Service");
  group.replaceChildren(new Option("Off",""), ...groups.map(g=>new Option("@"+g.bot+" · "+g.chatId,g.teamId+":"+g.chatId)));
  service.replaceChildren(new Option("Off",""), ...services.map(s=>new Option(s.name,s.id)));
  group.value = options.teamId ? options.teamId+":"+options.chatId : "";
  service.value = options.serviceId ?? "";
  field("Topic").value = options.topic ?? "";
  field("InApp").checked = options.inApp;
  field("Cooldown").value = options.cooldown;
  field("Probes").value = options.probeMinutes;
  field("History").replaceChildren(...history.map(item=>{
    const p = document.createElement("p");
    p.textContent = new Date(item.created).toLocaleString()+" · "+item.channel+" · "+item.status+" · "+item.message;
    return p;
  }));
  field("Save").disabled=false;
  field("Save").onclick = async () => {
    const [teamId,chatId] = group.value.split(":");
    const body = {inApp:field("InApp").checked,cooldown:Number(field("Cooldown").value),probeMinutes:Number(field("Probes").value),
      ...(teamId ? {teamId,chatId} : {}), ...(service.value ? {serviceId:service.value,topic:field("Topic").value.trim()} : {})};
    try {
      await api("/api/alerts",{method:"PUT",body:JSON.stringify(body)});
      field("Status").textContent = "Saved";
    } catch(error) {field("Status").textContent = error.message;}
  };
}
