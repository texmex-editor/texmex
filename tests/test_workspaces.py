from conftest import register_user, upload_file


def post(session, url, **body):
    response = session.post(url, json=body)
    assert response.status_code == 201, response.text
    return response.json()


def test_workspace_members_inherit_edit_access_and_lose_it_when_removed(base_url, alice, bob, anon):
    workspaces = f"{base_url}/api/workspaces"
    documents = f"{base_url}/api/documents"
    workspace = post(alice, workspaces, name="Research Team")
    workspace_url = f"{workspaces}/{workspace['id']}"
    assert anon.get(workspace_url).status_code == 401
    assert bob.get(workspace_url).status_code == 404
    assert bob.post(documents, json={"workspaceId": workspace["id"]}).status_code == 404

    post(alice, f"{workspace_url}/members", email=bob.email)
    assert alice.post(f"{workspace_url}/members", json={"email": bob.email}).status_code == 409
    assert bob.get(workspaces).json() == [{**workspace, "role": "member"}]
    assert bob.patch(workspace_url, json={"name": "Changed"}).status_code == 403
    assert bob.delete(f"{workspace_url}/members/{bob.user_id}").status_code == 403

    folder = post(bob, f"{workspace_url}/folders", name="Papers")
    document = post(bob, documents, title="Draft", workspaceId=workspace["id"], workspaceFolderId=folder["id"])
    document_url = f"{documents}/{document['id']}"
    assert document["role"] == "editor"
    assert document["workspaceFolderId"] == folder["id"]
    assert alice.get(document_url).json()["role"] == "owner"
    assert bob.put(document_url, json={"title": "Revised draft"}).status_code == 200
    assert upload_file(bob, document["id"], "notes.tex", b"Shared notes").status_code == 201
    assert any(item["id"] == document["id"] and item["role"] == "editor" for item in bob.get(documents).json())

    outsider = register_user("outsider")
    assert outsider.get(document_url).status_code == 403
    assert outsider.get(f"{document_url}/files").status_code == 403
    assert post(alice, f"{document_url}/collaborators", email=outsider.email, role="viewer")["role"] == "viewer"
    assert outsider.get(document_url).json()["workspaceId"] is None
    assert outsider.get(workspace_url).status_code == 404

    assert alice.delete(f"{workspace_url}/members/{bob.user_id}").status_code == 204
    assert bob.get(document_url).status_code == 403
    assert bob.put(document_url, json={"title": "No access"}).status_code == 403
    assert all(item["id"] != document["id"] for item in bob.get(documents).json())
    assert alice.get(document_url).json()["title"] == "Revised draft"
    assert outsider.get(document_url).json()["role"] == "viewer"


def test_workspace_folders_are_scoped_and_keep_their_documents(base_url, alice):
    workspaces = f"{base_url}/api/workspaces"
    documents = f"{base_url}/api/documents"
    workspace = post(alice, workspaces, name="Department")
    other = post(alice, workspaces, name="Unrelated team")
    workspace_url = f"{workspaces}/{workspace['id']}"
    folders = f"{workspace_url}/folders"
    parent = post(alice, folders, name="Projects")
    child = post(alice, folders, name="Drafts", parentId=parent["id"])
    foreign_folder = post(alice, f"{workspaces}/{other['id']}/folders", name="Elsewhere")

    assert alice.post(folders, json={"name": "Wrong parent", "parentId": foreign_folder["id"]}).status_code == 404
    assert alice.post(folders, json={"name": "Projects"}).status_code == 409
    assert alice.post(documents, json={"workspaceFolderId": child["id"]}).status_code == 400
    assert alice.post(documents, json={"workspaceId": workspace["id"], "workspaceFolderId": foreign_folder["id"]}).status_code == 404

    document = post(alice, documents, title="Report", workspaceId=workspace["id"], workspaceFolderId=child["id"])
    document_url = f"{documents}/{document['id']}"
    location = f"{workspace_url}/documents/{document['id']}/location"
    assert alice.patch(f"{folders}/{child['id']}", json={"name": "Final Drafts"}).status_code == 200
    assert alice.delete(f"{folders}/{child['id']}").status_code == 409
    assert alice.delete(f"{folders}/{parent['id']}").status_code == 409
    assert alice.patch(location, json={"folderId": foreign_folder["id"]}).status_code == 404
    assert alice.patch(location, json={"folderId": None}).status_code == 204
    assert alice.get(document_url).json()["workspaceFolderId"] is None
    assert alice.delete(f"{folders}/{child['id']}").status_code == 204
    assert alice.delete(f"{folders}/{parent['id']}").status_code == 204
    assert alice.delete(workspace_url).status_code == 409
    assert alice.delete(document_url).status_code == 200
    assert alice.delete(workspace_url).status_code == 204
