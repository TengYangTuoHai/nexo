import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { RemoteEnvironments } from "nexo/native";

const remote = new RemoteEnvironments();
const target = "nexo-history@127.0.0.1:2226";
const account = {
  name: "", host: "127.0.0.1", port: 2226, user: "nexo-history", password: "nexo",
  privateKey: "", passphrase: "", keyId: "", via: "",
};

function Fixture() {
  const status = signal("");
  const result = (answer: string, success: string) => {
    const response = JSON.parse(answer) as { ok?: boolean; message?: string };
    status.set(response.ok ? success : (response.message ?? "Fixture operation failed"));
  };
  const hasMachine = () => (JSON.parse(remote.list()) as { environments?: { target: string }[] })
    .environments?.some((environment) => environment.target === target);
  return (
    <View style={{ padding: 48, gap: 18 }}>
      <Button onPress={() => {
        if (hasMachine()) status.set("Already saved");
        else result(remote.saveAccount("", JSON.stringify(account)), "Saved");
      }}><Text>Save fixture machine</Text></Button>
      <Button onPress={() => {
        if (hasMachine()) result(remote.remove(target), "Removed");
        else status.set("Removed");
      }}><Text>Remove fixture machine</Text></Button>
      <Text>{status()}</Text>
    </View>
  );
}

mount(Fixture);
