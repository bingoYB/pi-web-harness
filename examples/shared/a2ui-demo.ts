// What the offline demo model writes on the pages that show generated
// interface: a form in the compact A2UI notation, then an answer to what the
// user submitted.
const FORM = `请填写下面的表单。
<a2ui>
surface("feedback")
$/form/name = ""
$/form/topic = ""
root = Card(Column([Text("反馈表单"), nameField, topicField, go]))
nameField = TextField("姓名", $/form/name)
topicField = TextField("想反馈的内容", $/form/topic)
go = Button(Text("提交"), action=Event("submit_feedback", {name: $/form/name, topic: $/form/topic}, userMessage="已提交反馈表单"))
</a2ui>
提交后我会收到你填写的内容。`;

/** The demo model's answer to an input. An action comes as the host describes it to a model. */
export function a2uiDemoReply(input: string) {
  if (!input.startsWith("The user acted on an interface")) return FORM;
  try {
    const { context } = JSON.parse(input.split("\n")[1] ?? "");
    return `已收到：${context.name || "匿名"} 反馈了“${context.topic || "（空）"}”。`;
  } catch {
    return "已收到一次操作。";
  }
}
