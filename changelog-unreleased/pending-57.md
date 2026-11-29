### `api create` no longer stalls installing the control plane's Traefik

New control planes run K3s v1.35.10. Its datastore no longer drops the API's ingress chart, which failed `api create` with `API_NOT_READY` after 25 minutes. A stalled install now logs its cause to the VM's serial console.
